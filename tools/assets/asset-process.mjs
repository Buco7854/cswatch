import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { readFile, writeFile } from 'node:fs/promises';
import { steamAssetLimits } from './steam-assets-plan.mjs';

export function deadlineSignal(parent, timeoutMs) {
  const deadline = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, deadline]) : deadline;
}

/** Trusted local executables only. Bounded diagnostics remain in private cache logs. */
export async function runAssetProcess(
  command,
  args,
  {
    cwd,
    home,
    temporary,
    signal,
    log,
    storageGuard,
    maxRss,
    allowFailure = false,
    timeoutMs = 30 * 60 * 1000,
  },
) {
  signal?.throwIfAborted();
  await storageGuard?.();
  signal?.throwIfAborted();
  return await new Promise((resolveJob, rejectJob) => {
    const child = spawn(command, args, {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: home,
        TMPDIR: temporary,
        LANG: 'C.UTF-8',
        TZ: 'UTC',
        NO_COLOR: '1',
        DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
        DOTNET_EnableDiagnostics: '0',
        // Keep native texture allocations and the parent worker inside the host budget.
        // .NET interprets this managed heap size as hexadecimal (4 GiB).
        DOTNET_GCHeapHardLimit: '100000000',
        DOTNET_GCConserveMemory: '9',
        DOTNET_PROCESSOR_COUNT: '2',
        // The exporter's pinned lightmap block encoder, when not at its image path.
        ...(process.env.CS2EXPORT_BCENC ? { CS2EXPORT_BCENC: process.env.CS2EXPORT_BCENC } : {}),
      },
    });
    let stdout = '',
      stderr = '',
      bytes = 0,
      failure,
      ended = false,
      guardPending;
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const kill = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    };
    const stop = () => {
      failure ||= new Error('Operator asset installation was cancelled.');
      if (!ended) kill();
    };
    const timer = setTimeout(() => {
      failure ||= Object.assign(new Error('Operator asset stage timed out.'), {
        code: 'ASSET_STAGE_TIMEOUT',
      });
      if (!ended) kill();
    }, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    const guardTimer = storageGuard
      ? setInterval(() => {
          if (guardPending || ended) return;
          guardPending = Promise.resolve()
            .then(async () => {
              if (maxRss) {
                const status = await readFile('/proc/' + child.pid + '/status', 'utf8').catch(
                  (error) => {
                    // The child can exit between the timer and the read.
                    if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
                    return '';
                  },
                );
                if (Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024 > maxRss)
                  throw Object.assign(Error('Asset stage RSS limit exceeded.'), {
                    code: 'ASSET_RSS_LIMIT',
                  });
              }
              await storageGuard();
            })
            .catch((error) => {
              failure ||=
                error instanceof Error ? error : new Error('Operator asset storage guard failed.');
              if (!ended) kill();
            })
            .finally(() => {
              guardPending = undefined;
            });
        }, 250)
      : undefined;
    const append = (kind, chunk) => {
      bytes += chunk.length;
      if (bytes > steamAssetLimits.logBytes) {
        failure ||= Object.assign(
          new Error('Operator asset diagnostics exceeded the output limit.'),
          {
            code: 'ASSET_OUTPUT_LIMIT',
          },
        );
        kill();
        return;
      }
      const decoded = decoders[kind].write(chunk);
      if (kind === 'stdout') stdout += decoded;
      else stderr += decoded;
    };
    child.stdout.on('data', (chunk) => append('stdout', chunk));
    child.stderr.on('data', (chunk) => append('stderr', chunk));
    child.once('error', (error) => {
      failure ||= error;
    });
    child.once('close', async (code, exitSignal) => {
      ended = true;
      clearInterval(guardTimer);
      kill();
      try {
        // Finish the one in-flight check before deciding whether this stage can
        // succeed. No late guard can mutate the result or kill another stage.
        await guardPending;
        stdout += decoders.stdout.end();
        stderr += decoders.stderr.end();
        if (log)
          await writeFile(
            log,
            stdout +
              stderr +
              `\nOperator process exit: ${code ?? 'none'}, signal: ${exitSignal ?? 'none'}\n`,
            { mode: 0o600, flag: 'wx' },
          );
        if (failure) throw failure;
        if (code !== 0 && !allowFailure)
          throw Object.assign(
            new Error(
              `Operator asset stage failed with exit ${code ?? 'none'}, signal ${exitSignal ?? 'none'}. See ${log || 'the private cache log'}.`,
            ),
            { exitCode: code },
          );
        resolveJob({ code, signal: exitSignal, stdout, stderr });
      } catch (error) {
        rejectJob(error);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      }
    });
    if (signal?.aborted) stop();
  });
}

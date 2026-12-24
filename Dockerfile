# syntax=docker/dockerfile:1
FROM node:26-bookworm-slim AS frontend
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
COPY shared/ /build/shared/
RUN npm run build

FROM node:26-bookworm-slim AS backend
WORKDIR /build/backend
ENV ONNXRUNTIME_NODE_INSTALL=skip
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
COPY backend/package*.json ./
RUN npm ci
# Declared after the dependency layers so a new revision only rebuilds the application.
ARG CSWATCH_REVISION=
ARG CSWATCH_BUILD_TIMESTAMP=
COPY backend/ ./
COPY shared/ /build/shared/
RUN npm run build && npm prune --omit=dev

# Optional operator asset tooling. This target never contains the app's native
# parser, database/auth/provider dependencies or proprietary game resources.
FROM node:26-bookworm-slim AS native-export
WORKDIR /build/tools/cs2export
ENV DOTNET_ROOT=/opt/dotnet DOTNET_CLI_TELEMETRY_OPTOUT=1 PATH=/opt/dotnet:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates libicu72 && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /opt/dotnet .vrf \
    && curl -fsSL https://builds.dotnet.microsoft.com/dotnet/Sdk/11.0.101/dotnet-sdk-11.0.101-linux-x64.tar.gz -o /tmp/sdk.tgz \
    && echo "295c0ef8402bc44557afca3ec502aae5cff0fd3b0311e3aa617b15b04d5346bec039012c109fc27f116ab4db2b96f3af0846d72b38dfc5fd7d1aa2c0fc2d6c06  /tmp/sdk.tgz" | sha512sum -c - \
    && tar -xf /tmp/sdk.tgz -C /opt/dotnet && rm /tmp/sdk.tgz \
    && curl -fsSL https://codeload.github.com/ValveResourceFormat/ValveResourceFormat/tar.gz/refs/tags/21.1 -o /tmp/vrf.tgz \
    && echo "6700eb517c5969464d7867f240ecfe6c6ba57ceecf6ba0e82779ef5dbb7a9928  /tmp/vrf.tgz" | sha256sum -c - \
    && tar -xf /tmp/vrf.tgz -C .vrf && rm /tmp/vrf.tgz
COPY tools/cs2export/*.cs tools/cs2export/*.csproj tools/cs2export/global.json tools/cs2export/Directory.Build.targets ./
RUN dotnet publish -c Release -r linux-x64 --self-contained false -o /export \
    && dotnet publish .vrf/ValveResourceFormat-21.1/CLI/CLI.csproj -c Release -r linux-x64 --self-contained true -p:RuntimeFrameworkVersion=11.0.1 -o /s2v

# Phone texture encoder: Arm astc-encoder 5.7.1 (Apache-2.0), built from a checksum-pinned tag.
FROM node:26-bookworm-slim AS astcenc
WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates cmake make g++ && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://codeload.github.com/ARM-software/astc-encoder/tar.gz/refs/tags/5.7.1 -o astc.tgz \
    && echo "37ff3928c4c156fb3ac0d1adb5df144ff9c5cdbc8a8e1ffeb20229cc7f35c767  astc.tgz" | sha256sum -c - \
    && tar -xf astc.tgz && cmake -S astc-encoder-5.7.1 -B out -DCMAKE_BUILD_TYPE=Release -DASTCENC_ISA_SSE41=ON -DASTCENC_CLI=ON \
    && cmake --build out -j"$(nproc)" && mkdir -p /opt/astcenc \
    && cp out/Source/astcenc-sse4.1 /opt/astcenc/astcenc && cp astc-encoder-5.7.1/LICENSE.txt /opt/astcenc/LICENSE.txt
# Lightmap mip encoder: Convection Texture Tools (MIT) at a checksum-pinned commit, with the
# exporter's C ABI wrapper.
COPY tools/cs2export/native/bcenc.cpp ./
RUN curl -fsSL https://codeload.github.com/elasota/ConvectionKernels/tar.gz/350416daa4e98f1c17ffc273b134d0120a2ef230 -o cvtt.tgz \
    && echo "955df000fff2480962509bfbea767bb1c53b5b29883aba94ad832ad42f075803  cvtt.tgz" | sha256sum -c - \
    && tar -xf cvtt.tgz && mkdir -p /opt/cs2bcenc \
    && g++ -O2 -fPIC -shared -std=c++11 -DCVTT_SINGLE_FILE -Wl,--no-undefined -IConvectionKernels-350416daa4e98f1c17ffc273b134d0120a2ef230 \
       -o /opt/cs2bcenc/libcs2bcenc.so ConvectionKernels-350416daa4e98f1c17ffc273b134d0120a2ef230/ConvectionKernels_SingleFile.cpp bcenc.cpp \
    && cp ConvectionKernels-350416daa4e98f1c17ffc273b134d0120a2ef230/LICENSE.txt /opt/cs2bcenc/LICENSE.txt

FROM node:26-bookworm-slim AS asset-build
WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
COPY tools/assets/package*.json ./tools/assets/
RUN npm ci --prefix tools/assets --omit=dev
COPY tools/assets/*.mjs ./tools/assets/
COPY tools/assets/native/asset-network-deny.c ./tools/assets/native/
COPY shared/map-previews.json shared/equipment-models.json shared/map-breakables.mjs shared/agent-models.json shared/agent-models.mjs shared/model-resource-id.mjs ./shared/
RUN node tools/assets/build-network-deny.mjs --output tools/assets/bin/asset-network-deny \
    && node -e "const fs=require('node:fs'); for (const name of fs.readdirSync('tools/assets')) if (name.endsWith('.test.mjs') || name === 'update-body-sounds.mjs') fs.unlinkSync('tools/assets/'+name)"

# The bundled npm CLI brings vulnerable build-only dependencies into the base image.
# Both published targets run Node directly.
FROM node:26-bookworm-slim AS runtime-base
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

FROM runtime-base AS assets
ENV NODE_ENV=production MAP_ASSETS_DIR=/map-assets MAP_JOBS_DIR=/map-jobs MAP_CACHE_DIR=/map-cache MAP_CATALOG_FILE=/map-catalog/catalog.json
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libicu72 util-linux unzip tar gzip && rm -rf /var/lib/apt/lists/*
ENV DOTNET_ROOT=/opt/dotnet DOTNET_CLI_TELEMETRY_OPTOUT=1 ASTCENC_PATH=/opt/astcenc/astcenc
COPY --from=astcenc /opt/astcenc /opt/astcenc
COPY --from=astcenc /opt/cs2bcenc /opt/cs2bcenc
COPY --from=native-export /opt/dotnet/dotnet /opt/dotnet/dotnet
COPY --from=native-export /opt/dotnet/host /opt/dotnet/host
COPY --from=native-export /opt/dotnet/shared /opt/dotnet/shared
COPY --from=native-export /export ./tools/cs2export/bin/Release/net11.0
COPY --from=native-export /s2v ./tools/cs2export/bin/Release/s2v
COPY --from=native-export /build/tools/cs2export/.vrf/ValveResourceFormat-21.1/Renderer/Resources/brdf_lut.vtex_c ./tools/cs2export/.vrf/ValveResourceFormat-21.1/Renderer/Resources/brdf_lut.vtex_c
COPY tools/cs2export/*.mjs tools/cs2export/cs2export.csproj tools/cs2export/THIRD_PARTY_NOTICES.txt ./tools/cs2export/
COPY --from=frontend /build/frontend/node_modules/meshoptimizer ./frontend/node_modules/meshoptimizer
COPY --from=frontend /build/frontend/node_modules/three ./frontend/node_modules/three
COPY frontend/src/world/block-layout.mjs frontend/src/world/mesh-prediction.mjs ./frontend/src/world/
COPY shared/model-resource-id.mjs shared/native-world-format.mjs ./shared/
COPY --from=backend /build/backend/dist/native-world-format.mjs /build/backend/dist/native-map-files.js ./backend/dist/
COPY --from=asset-build /build/tools/assets/package*.json ./tools/assets/
COPY --from=asset-build /build/tools/assets/node_modules ./tools/assets/node_modules
COPY --from=asset-build /build/tools/assets/*.mjs ./tools/assets/
COPY --from=asset-build /build/tools/assets/bin/asset-network-deny ./tools/assets/bin/asset-network-deny
COPY --from=backend /build/backend/dist/map-catalog.js /build/backend/dist/map-identity.js /build/backend/dist/map-jobs.js /build/backend/dist/map-asset-files.js /build/backend/dist/asset-content.js /build/backend/dist/map-removals.js /build/backend/dist/map-eviction.js /build/backend/dist/presentation-assets.js /build/backend/dist/png.js /build/backend/dist/asset-preparer.js /build/backend/dist/agent-model-requests.js /build/backend/dist/agent-models.mjs /build/backend/dist/agent-models.json /build/backend/dist/model-resource-id.mjs ./backend/dist/
COPY --from=backend /build/backend/node_modules/zod ./backend/node_modules/zod
COPY shared/equipment-icons.json shared/equipment-models.json shared/agent-animation.json shared/agent-animation-contract.mjs shared/map-previews.json shared/gameplay-sounds.json shared/gameplay-sound-files.mjs shared/gameplay-sound-bank.mjs shared/effect-textures.json shared/effect-texture-bank.mjs shared/map-breakables.mjs shared/agent-actions.json shared/agent-actions.mjs shared/agent-models.json shared/agent-models.mjs ./shared/
RUN mkdir -p /map-assets /map-jobs /map-cache /map-catalog \
    && node -e "const fs=require('node:fs'); fs.writeFileSync('backend/package.json', JSON.stringify({type:'module',private:true})); fs.writeFileSync('/map-catalog/catalog.json',JSON.stringify({schemaVersion:1,entries:[]})+'\n',{mode:0o640})" \
    && chown -R node:node /map-assets /map-jobs /map-cache /map-catalog
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node --input-type=module -e "import {mapWorkerAvailable} from './backend/dist/map-jobs.js'; process.exit(await mapWorkerAvailable(process.env.MAP_JOBS_DIR)?0:1)"
# Per-build identity last, so a new revision reuses every cached layer above.
ARG CSWATCH_REVISION=
ARG CSWATCH_BUILD_TIMESTAMP=
LABEL org.opencontainers.image.source="https://github.com/Buco7854/cswatch" \
      org.opencontainers.image.revision="${CSWATCH_REVISION}" \
      org.opencontainers.image.created="${CSWATCH_BUILD_TIMESTAMP}"
CMD ["node", "tools/assets/map-worker.mjs"]

# Keep the application runtime last: an ordinary docker build remains the web image.
FROM runtime-base AS runtime
ENV NODE_ENV=production DATA_DIR=/data FRONTEND_DIR=/app/frontend PORT=8000
WORKDIR /app
COPY --from=backend --chown=node:node /build/backend/dist ./dist
COPY --from=backend --chown=node:node /build/backend/node_modules ./node_modules
COPY --from=backend --chown=node:node /build/backend/package.json ./package.json
COPY --from=frontend --chown=node:node /build/frontend/dist ./frontend
RUN mkdir -p /data /map-assets /map-jobs /map-cache /map-catalog \
    && node -e "require('node:fs').writeFileSync('/map-catalog/catalog.json',JSON.stringify({schemaVersion:1,entries:[]})+'\n',{mode:0o640})" \
    && chown -R node:node /data /map-assets /map-jobs /map-cache /map-catalog
USER node
EXPOSE 8000
# fetch() never sends a custom Host header, so the probe uses node:http to pass the APP_URL host check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "require('node:http').get({host:'127.0.0.1',port:8000,path:'/api/health',headers:{host:new URL(process.env.APP_URL).host},timeout:4000},r=>{r.resume();process.exit(r.statusCode===200?0:1)}).on('error',()=>process.exit(1)).on('timeout',()=>process.exit(1))"
# Per-build identity last, so a new revision reuses every cached layer above.
ARG CSWATCH_REVISION=
ARG CSWATCH_BUILD_TIMESTAMP=
LABEL org.opencontainers.image.source="https://github.com/Buco7854/cswatch" \
      org.opencontainers.image.revision="${CSWATCH_REVISION}" \
      org.opencontainers.image.created="${CSWATCH_BUILD_TIMESTAMP}"
CMD ["node", "dist/server.js"]

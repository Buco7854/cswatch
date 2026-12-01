import { useMemo } from 'react';
import i18n from '../i18n';
import type { Playback } from '../types';
import type { ViewerSettings } from '../playback';
import type { ReviewRound } from '../review-events';
import { throwInputAt, type ReviewMomentIndex, type indexThrowInputs } from '../review-moments';
import ThrowInputBadges from './ThrowInputBadges';
import { reviewTime } from '../review-time';

export function useReviewFeedRows(
  data: Playback | null,
  feedRound: ReviewRound | undefined,
  reviewIndex: ReviewMomentIndex | null,
  throwInputs: ReturnType<typeof indexThrowInputs>,
  inputLayout: ViewerSettings['inputLayout'],
  first: number,
  rate: number,
) {
  return useMemo(() => {
    if (!data || !feedRound) return { feedKills: [], feedUtilities: [] };

    const feedKills = (reviewIndex?.kills || [])
      .filter((moment) => moment.tick >= feedRound.start && moment.tick <= feedRound.end)
      .map((moment) => ({
        id: moment.id,
        tick: moment.tick,
        timeLabel: reviewTime((moment.tick - first) / rate),
        actor: { id: moment.attackerId || '', name: moment.attacker, team: moment.attackerTeam },
        target: { id: moment.victimId || '', name: moment.victim, team: moment.victimTeam },
        weapon: moment.weapon,
        headshot: moment.headshot,
        canReplayAttacker: Boolean(moment.attackerId && moment.attackerId !== moment.victimId),
        canReplayVictim: Boolean(moment.victimId),
      }));
    const feedUtilities = (reviewIndex?.utilities || [])
      .filter((moment) => moment.tick >= feedRound.start && moment.tick <= feedRound.end)
      .map((moment) => {
        const player = data.players.find((player) => player.id === moment.throwerId);
        const event = data.events[moment.eventIndex];
        const team = event?.user_team_num;
        return {
          id: moment.id,
          tick: moment.tick,
          timeLabel: reviewTime((moment.tick - first) / rate),
          actor: {
            id: moment.throwerId,
            name: typeof event?.user_name === 'string' ? event.user_name : player?.name || '',
            team: team === 2 || team === 3 ? team : undefined,
          },
          weapon: moment.weapon,
          canReplayThrow: true,
          canViewLanding: Boolean(moment.landing),
          inputBadges: (
            <ThrowInputBadges
              snapshot={throwInputAt(throwInputs, moment)}
              layout={inputLayout}
              synthetic={data.sample}
            />
          ),
        };
      });
    return { feedKills, feedUtilities };
  }, [
    reviewIndex,
    throwInputs,
    inputLayout,
    first,
    rate,
    feedRound?.start,
    feedRound?.end,
    i18n.language,
    data?.events,
    data?.players,
  ]);
}

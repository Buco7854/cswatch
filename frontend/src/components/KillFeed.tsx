import { t } from '../i18n';
import { equipmentName } from '../equipment-display';
import type { killfeedAt } from '../spectator-state';
import EquipmentGlyph from './EquipmentGlyph';
import ReviewEventGlyph from './ReviewEventGlyph';
import './kill-feed.css';

export default function KillFeed({ events }: { events: ReturnType<typeof killfeedAt> }) {
  return (
    <div className="killfeed">
      {events.map((e, i) => (
        <div key={i} className="killfeed-entry">
          <strong>{e.attacker_name || t('World')}</strong>
          <span
            className="killfeed-weapon"
            role="img"
            aria-label={
              (e.weapon ? equipmentName(e.weapon) : t('eliminated')) +
              (e.headshot === true ? ` · ${t('Headshot')}` : '')
            }
          >
            {e.weapon ? (
              <EquipmentGlyph item={e.weapon} />
            ) : (
              <ReviewEventGlyph event={{ type: 'elimination' }} />
            )}
            {e.headshot === true && (
              <ReviewEventGlyph event={{ type: 'kill' }} detail="headshot" size={14} />
            )}
          </span>
          <span className="killfeed-player">{e.user_name || t('Player')}</span>
        </div>
      ))}
    </div>
  );
}

import { defaultCrosshairCode, type CrosshairStyle } from '../crosshair';
import { t } from '../i18n';
import Crosshair from './Crosshair';
import RecordedCrosshair from './RecordedCrosshair';

/** The viewer's own crosshair: the default share code, drawn exactly like a recorded crosshair,
 * until the viewer edits it. */
export default function OwnCrosshair({
  style,
  preview = false,
}: {
  style?: CrosshairStyle;
  preview?: boolean;
}) {
  return style ? (
    <Crosshair value={style} preview={preview} label={t('Custom crosshair preview')} />
  ) : (
    <RecordedCrosshair code={defaultCrosshairCode} preview={preview} source="default" />
  );
}

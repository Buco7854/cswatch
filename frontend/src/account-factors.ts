import type { FactorResult } from './auth-actions';

export type Passkey = {
  id: string;
  name: string;
  device_type: 'multiDevice' | 'singleDevice';
  backed_up: boolean;
  created_at: number;
  last_used_at: number | null;
};

export type SecurityData = {
  passkeys: Passkey[];
  totp: { created_at: number } | null;
  recovery_codes_remaining: number;
};

export type SaveFactor = (
  request: Promise<FactorResult | undefined>,
  startedCsrf: string,
) => Promise<void>;

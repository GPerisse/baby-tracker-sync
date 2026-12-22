import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { authStorage } from './authStorage';

interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
}

function readSupabaseConfig(): SupabaseEnvConfig | null {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() ?? '';
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? '';
  if (!url || !anonKey) {
    return null;
  }
  return { url, anonKey };
}

let singletonClient: SupabaseClient | null = null;
let singletonConfigSignature: string | null = null;

export function isSupabaseConfigured(): boolean {
  return readSupabaseConfig() !== null;
}

export function getSupabaseClient(): SupabaseClient | null {
  const config = readSupabaseConfig();
  if (!config) {
    return null;
  }

  const signature = `${config.url}::${config.anonKey}`;
  if (singletonClient && singletonConfigSignature === signature) {
    return singletonClient;
  }

  try {
    singletonClient = createClient(config.url, config.anonKey, {
      auth: {
        storage: authStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    });
    singletonConfigSignature = signature;
    return singletonClient;
  } catch {
    return null;
  }
}

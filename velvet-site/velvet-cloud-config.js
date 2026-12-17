/* ============================================================
   THE VELVET — SHARED CLOUD SYNC CONFIGURATION (v2 Realtime)
   ------------------------------------------------------------
   Backend: Supabase PostgreSQL + Realtime + Atomic RPCs
   URL:     https://xbpbfsmnqtetnhfcbmki.supabase.co
   NOTE:    Publishable anon key only — never put service_role here.
   ============================================================ */
window.VELVET_CLOUD_CONFIG = {
  supabaseUrl: 'https://xbpbfsmnqtetnhfcbmki.supabase.co',
  supabaseKey: 'sb_publishable_upp62gEOG4Nd1ELXWkVBJg_HbiYlccs',
  supabaseTable: 'velvet_kv',
  data: 'data',
  media: 'media',

  // v2 Event-Driven Sync Settings
  realtimeEnabled: true,
  rpcVersion: 'v2',
  realtimeChannel: 'velvet-realtime-hub-v2',
  reconnectBaseDelayMs: 1000,
  reconnectMaxDelayMs: 15000,
  fallbackSafetyPullMs: 45000, // Low-frequency safety net ONLY if WebSocket drops

  // Logo persistence defaults
  logoCacheName: 'velvet-logo-v1',
  defaultLogoUrl: 'images/velvet-logo-default.svg'
};

// Backwards/alias convenience
window.VELVET_CLOUD = window.VELVET_CLOUD_CONFIG;

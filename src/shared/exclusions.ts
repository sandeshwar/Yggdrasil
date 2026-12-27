export const MAX_BYTES = 1024 * 1024;
export const EXCLUDED_DIRS = new Set([
  'Yggdrasil reviews',
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  'vendor',
  'target',
  '.next',
  '.nuxt',
  '.turbo',
  'dist',
  'dist-electron',
  'build',
  'release',
  'coverage',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  '.gradle',
  '.idea',
  '.yarn',
]);
export const EXCLUDED_FILE =
  /^(?:\.auri-[\da-f-]{36}\.tmp|\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_rsa|id_ed25519|.*\.(?:pem|key|p12|pfx|lock|map|min\.[cm]?js|png|jpe?g|gif|ico|woff2?|ttf|pdf|zip|bin|db|sqlite3?|wasm|class|jar))$/i;

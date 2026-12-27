// Chromium's virtual display keeps the normal renderer sandbox in Linux CI.
export const displayFlags =
  process.platform === 'linux' && process.env.YGGDRASIL_HEADLESS === '1' ? ['--ozone-platform=headless'] : [];

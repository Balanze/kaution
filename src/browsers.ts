// Browsers keep their history, cookies and passwords in databases. Looking for new agents (newcomers.ts) opens databases, so a
// browser's folder is never one of them, on any system: not by its name, and not one with another name that is laid out like it.
const NAMES = ['google-chrome', 'chrome', 'chromium', 'ungoogled-chromium', 'thorium', 'thorium-browser', 'microsoft-edge', 'msedge', 'brave', 'brave-browser', 'vivaldi', 'opera', 'opera-software', 'opera-gx', 'yandex-browser',
  'firefox', 'librewolf', 'waterfox', 'floorp', 'zen-browser', 'tor-browser', 'mullvad-browser', 'arc', 'orion', 'epiphany', 'safari', 'com-apple-safari', 'com-operasoftware-opera', 'company-thebrowser-browser'];
const RELEASE = '(-(stable|beta|dev|developer|developer-edition|canary|unstable|nightly|snapshot|esr|for-testing))*';
const BROWSER = new RegExp(`^(${NAMES.join('|')})${RELEASE}$`);

// slug: the folder's name in lower case, with "-" between its words
export const isBrowserName = (slug: string): boolean => BROWSER.test(slug);

// names: what is in the folder. True for a folder of profiles, and for one profile
export function isBrowserFolder(names: string[]): boolean {
  const has = (name: string) => names.includes(name);
  const chromium = has('Local State') && names.some(n => /^(Default|Profile \d+)$/.test(n));
  return chromium || has('profiles.ini') || has('Login Data') || has('places.sqlite');
}

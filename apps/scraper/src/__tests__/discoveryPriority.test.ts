import {
  scoreDiscoveryCandidate,
  sortDiscoveryCandidates,
  summarizeDiscoveryTiers,
} from '../utils/discoveryPriority';

let passed = 0;
let failed = 0;

function eq<T>(label: string, actual: T, expected: T) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${label}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
  }
}

console.log('=== Discovery Tiered Priority Queue Unit Tests ===');

// Tier 1: High-value electronics & major appliances
const t1Haier = scoreDiscoveryCandidate('https://www.telemart.pk/products/haier-h50s800ux-50-inch-4k-qled-google-tv');
eq('Haier H50S800UX is Tier 1', t1Haier.tier, 1);
eq('Haier H50S800UX score 100', t1Haier.score, 100);

eq('iPhone 16 Pro is Tier 1', scoreDiscoveryCandidate('https://priceoye.pk/mobiles/apple/apple-iphone-16-pro').score, 100);
eq('Samsung Galaxy S25 Ultra is Tier 1', scoreDiscoveryCandidate('https://www.telemart.pk/products/samsung-galaxy-s25-ultra').score, 100);
eq('MacBook Air M4 is Tier 1', scoreDiscoveryCandidate('https://www.shophive.com/apple-macbook-air-m4').score, 100);
eq('Haier 1.5 Ton Inverter AC is Tier 1', scoreDiscoveryCandidate('https://alfatah.com.pk/products/haier-1-5-ton-inverter-ac').score, 100);
eq('Haier Glass Door Fridge is Tier 1 (not demoted by glass door)', scoreDiscoveryCandidate('https://www.telemart.pk/products/haier-hrf-538-glass-door-refrigerator').score, 100);
eq('PlayStation 5 Slim is Tier 1', scoreDiscoveryCandidate('https://www.shophive.com/sony-playstation-5-ps5-slim').score, 100);
eq('AirPods Pro 2 with charging case is Tier 1', scoreDiscoveryCandidate('https://priceoye.pk/wireless-earbuds/apple/apple-airpods-pro-2-with-magsafe-charging-case').score, 100);
eq('ASUS OLED Gaming Monitor is Tier 1', scoreDiscoveryCandidate('https://www.shophive.com/asus-rog-oled-gaming-monitor').score, 100);
eq('Dawlance Dishwasher is Tier 1', scoreDiscoveryCandidate('https://alfatah.com.pk/products/dawlance-ddw-1480-dishwasher').score, 100);

// Tier 2: Small appliances & tech
eq('Microwave Oven is Tier 2', scoreDiscoveryCandidate('https://www.telemart.pk/products/dawlance-dw-131-microwave-oven').tier, 2);
eq('Air Fryer score 50', scoreDiscoveryCandidate('https://alfatah.com.pk/products/philips-essential-air-fryer').score, 50);
eq('WiFi Router is Tier 2', scoreDiscoveryCandidate('https://www.shophive.com/tp-link-archer-ax55-router').score, 50);
eq('Power Bank is Tier 2', scoreDiscoveryCandidate('https://priceoye.pk/power-banks/anker/anker-20000mah-power-bank').score, 50);
eq('Samsung NVMe SSD is Tier 2', scoreDiscoveryCandidate('https://www.shophive.com/samsung-990-pro-1tb-nvme-ssd').score, 50);
eq('Water Dispenser is Tier 2', scoreDiscoveryCandidate('https://www.telemart.pk/products/haier-hwd-49535-water-dispenser').score, 50);
eq('Mobile car charger is Tier 2 (not Tier 1 mobile)', scoreDiscoveryCandidate('https://priceoye.pk/mobile-car-chargers/dudao/dudao-r2pro-b-wireless-fm-car-charger-pd25w').tier, 2);
eq('Mobile charger is Tier 2 (not Tier 1 mobile)', scoreDiscoveryCandidate('https://priceoye.pk/mobile-chargers/anker/anker-65w-gan-charger').tier, 2);

// Tier 3: Long-tail & accessory demotion (EVEN with Tier 1 keywords!)
eq('iPhone 16 Pro back cover demoted to Tier 3', scoreDiscoveryCandidate('https://www.telemart.pk/products/iphone-16-pro-back-cover').tier, 3);
eq('iPhone 16 Pro back cover score 10', scoreDiscoveryCandidate('https://www.telemart.pk/products/iphone-16-pro-back-cover').score, 10);
eq('TCL 50 inch QLED TV wall mount demoted to Tier 3', scoreDiscoveryCandidate('https://www.telemart.pk/products/tcl-50-inch-qled-tv-wall-mount').tier, 3);
eq('iPhone tempered glass demoted to Tier 3', scoreDiscoveryCandidate('https://www.telemart.pk/products/iphone-16-tempered-glass-protector').tier, 3);
eq('Samsung TV remote control demoted to Tier 3', scoreDiscoveryCandidate('https://www.telemart.pk/products/samsung-smart-tv-remote-control').tier, 3);
eq('iPhone charging cable demoted to Tier 3', scoreDiscoveryCandidate('https://priceoye.pk/mobile-cables/apple/apple-iphone-usb-c-cable').tier, 3);
eq('Monitor stand demoted to Tier 3', scoreDiscoveryCandidate('https://www.shophive.com/adjustable-monitor-stand').tier, 3);
eq('TV bracket demoted to Tier 3', scoreDiscoveryCandidate('https://www.telemart.pk/products/universal-led-tv-bracket').tier, 3);
eq('AirPods replacement charging case demoted to Tier 3', scoreDiscoveryCandidate('https://www.telemart.pk/products/airpods-pro-replacement-charging-case').tier, 3);
eq('Grocery tea is Tier 3', scoreDiscoveryCandidate('https://www.naheed.pk/tapal-danedar-black-tea-900g').tier, 3);
eq('Medical tablets guarded against Tier 1 laptop/tablet', scoreDiscoveryCandidate('https://www.naheed.pk/panadol-extra-tablets-10s').tier, 3);

// Sorting: tierScore DESC, lastmodMs DESC
const sorted = sortDiscoveryCandidates([
  { url: 'https://www.telemart.pk/products/iphone-16-pro-back-cover', lastmodMs: Date.parse('2027-01-02T10:00:00Z') },
  { url: 'https://www.telemart.pk/products/philips-air-fryer', lastmodMs: Date.parse('2027-01-02T09:00:00Z') },
  { url: 'https://www.telemart.pk/products/haier-h50s800ux-50-inch-4k-qled-google-tv', lastmodMs: Date.parse('2026-12-01T00:00:00Z') },
  { url: 'https://www.telemart.pk/products/samsung-galaxy-s26-ultra', lastmodMs: Date.parse('2027-01-01T00:00:00Z') },
  { url: 'https://www.telemart.pk/products/dawlance-microwave-oven', lastmodMs: Date.parse('2027-01-02T12:00:00Z') },
]);

eq('Sort #1 is newest Tier 1 (S26 Ultra)', sorted[0].url.includes('s26-ultra'), true);
eq('Sort #2 is older Tier 1 (H50S800UX > newer T2/T3)', sorted[1].url.includes('h50s800ux'), true);
eq('Sort #3 is newest Tier 2 (microwave)', sorted[2].url.includes('microwave'), true);
eq('Sort #4 is older Tier 2 (air-fryer)', sorted[3].url.includes('air-fryer'), true);
eq('Sort #5 is newest Tier 3 (back-cover)', sorted[4].url.includes('back-cover'), true);

const counts = summarizeDiscoveryTiers(sorted);
eq('Summary tier1 === 2', counts.tier1, 2);
eq('Summary tier2 === 2', counts.tier2, 2);
eq('Summary tier3 === 1', counts.tier3, 1);

console.log(`Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

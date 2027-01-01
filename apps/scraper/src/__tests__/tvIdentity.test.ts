import { parseTvIdentity, extractTvSizeInchesFromVariant, buildCanonicalVariantKey } from '@pakprice/shared';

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

console.log('=== TV Identity & Screen-Size Normalizer Unit Tests ===');

// TCL S51K across retailers (32", 40", 43", 50")
const tcl32 = parseTvIdentity('TCL 32 Inch HDR QLED Google Smart TV With HVA Panel, 1920 X 1080 Full HD Resolution, 280 Nits Brightness, 60Hz Refresh Rate, 32S51K', 'TCL');
eq('TCL 32S51K size', tcl32.screenSizeInches, 32);
eq('TCL 32S51K series', tcl32.seriesCode, 'S51K');
eq('TCL 32S51K canonicalModelCode', tcl32.canonicalModelCode, '32S51K');
eq('TCL 32S51K variantKey', tcl32.variantKey, '32in');
eq('TCL 32S51K variantLabel', tcl32.variantLabel, '32"');
eq('TCL 32S51K parentGroupKey', tcl32.parentGroupKey, 'tcl||s51k');

const tcl40 = parseTvIdentity('TCL 40 Inch HDR QLED Google Smart TV, 40S51K', 'TCL');
const tcl43 = parseTvIdentity('TCL 43 Inch 4K QLED TV (S51K)', 'TCL');
const tcl50 = parseTvIdentity('TCL 50 Inch HDR QLED Google Smart TV, 50S51K', 'TCL');
eq('TCL 40S51K size', tcl40.screenSizeInches, 40);
eq('TCL 43S51K paren series', tcl43.seriesCode, 'S51K');
eq('TCL 43S51K size', tcl43.screenSizeInches, 43);
eq('TCL 50S51K size', tcl50.screenSizeInches, 50);
eq('All S51K share identical parentGroupKey', new Set([tcl32.parentGroupKey, tcl40.parentGroupKey, tcl43.parentGroupKey, tcl50.parentGroupKey]).size, 1);
eq('Distinct sizes have distinct variantKeys', new Set([tcl32.variantKey, tcl40.variantKey, tcl43.variantKey, tcl50.variantKey]).size, 4);

// TCL S59K duplicate pair (same 43" + 32" + 50″ double prime)
const s59_43a = parseTvIdentity('TCL 43 Inch 4K QLED TV (S59K)', 'TCL');
const s59_43b = parseTvIdentity('TCL 43S59K 43" HDR10 FHD QLED TV', 'TCL');
eq('S59K 43a parent === 43b parent', s59_43a.parentGroupKey, s59_43b.parentGroupKey);
eq('S59K 43a variantKey === 43b variantKey', s59_43a.variantKey, s59_43b.variantKey);
eq('S59K 43a canonicalModel === 43S59K', s59_43a.canonicalModelCode, '43S59K');

const s59_50 = parseTvIdentity('TCL 50″ 50S59K QLED FHD Smart TV 2025', 'TCL');
eq('S59K 50 double-prime size', s59_50.screenSizeInches, 50);
eq('S59K 50 series', s59_50.seriesCode, 'S59K');

// TCL S5K MUST stay separate from S51K and S59K
const s5k = parseTvIdentity('TCL 43 Inch 4K QLED TV (S5K)', 'TCL');
eq('S5K series !== S51K', s5k.seriesCode, 'S5K');
eq('S5K parentGroupKey distinct', s5k.parentGroupKey === tcl43.parentGroupKey, false);

// TCL iFFALCON sub-brand isolation
const iffalcon43 = parseTvIdentity('TCL iFFALCON 43S55A 43" 2K QLED TV', 'TCL');
eq('iFFALCON subBrand', iffalcon43.subBrand, 'iFFALCON');
eq('iFFALCON size', iffalcon43.screenSizeInches, 43);
eq('iFFALCON series', iffalcon43.seriesCode, 'S55A');
eq('iFFALCON parentGroupKey', iffalcon43.parentGroupKey, 'tcl|iffalcon|s55a');

// TCL sizeless listing MUST stay safe/unspecified
const sizeless = parseTvIdentity('Tcl S51K Fhd Google Tv', 'TCL');
eq('sizeless screenSizeInches is null', sizeless.screenSizeInches, null);
eq('sizeless seriesCode extracted', sizeless.seriesCode, 'S51K');
eq('sizeless variantKey is unspecified', sizeless.variantKey, 'unspecified');

// Samsung UA / QA patterns
const sam43 = parseTvIdentity('Samsung UA43DU7000 43 Inch Crystal UHD 4K Smart TV', 'Samsung');
eq('Samsung UA43DU7000 size', sam43.screenSizeInches, 43);
eq('Samsung UA43DU7000 series', sam43.seriesCode, 'DU7000');
const sam55 = parseTvIdentity('Samsung QA55Q60D 55" 4K QLED Smart TV', 'Samsung');
eq('Samsung QA55Q60D size', sam55.screenSizeInches, 55);
eq('Samsung QA55Q60D series', sam55.seriesCode, 'Q60D');
const samRegional = parseTvIdentity('Samsung 55 Inch 4K UHD Smart LED TV UA55U8000FUSMM', 'Samsung');
eq('Samsung UA55U8000FUSMM size', samRegional.screenSizeInches, 55);
eq('Samsung UA55U8000FUSMM series', samRegional.seriesCode, 'U8000');

// Haier H / LE patterns
const haier32 = parseTvIdentity('Haier H32K800FX 32 Inch HD LED Google TV', 'Haier');
eq('Haier H32K800FX size', haier32.screenSizeInches, 32);
eq('Haier H32K800FX series', haier32.seriesCode, 'K800FX');
const haier50 = parseTvIdentity('Haier H50S800UX 50" 4K UHD QLED Google TV', 'Haier');
eq('Haier H50S800UX size', haier50.screenSizeInches, 50);
eq('Haier H50S800UX series', haier50.seriesCode, 'S800UX');
const haierLe = parseTvIdentity('Haier LE43K6600 43-inch Smart LED TV', 'Haier');
eq('Haier LE43K6600 size', haierLe.screenSizeInches, 43);
eq('Haier LE43K6600 series', haierLe.seriesCode, 'K6600');

// LG OLED / UT / QNED
const lgOled = parseTvIdentity('LG OLED55C4PSA 55 Inch 4K Smart OLED TV', 'LG');
eq('LG OLED55C4 size', lgOled.screenSizeInches, 55);
eq('LG OLED55C4 series', lgOled.seriesCode, 'OLEDC4');
const lgUt = parseTvIdentity('LG 43UT8000 43" 4K Smart TV', 'LG');
eq('LG 43UT8000 size', lgUt.screenSizeInches, 43);
eq('LG 43UT8000 series', lgUt.seriesCode, 'UT8000');

// Sony KD / XR / K
const sony55 = parseTvIdentity('Sony Bravia KD-55X75K 55 Inch 4K Google TV', 'Sony');
eq('Sony KD-55X75K size', sony55.screenSizeInches, 55);
eq('Sony KD-55X75K series', sony55.seriesCode, 'X75K');
const sonyK = parseTvIdentity('Sony Bravia K-65S30 65" 4K Smart TV', 'Sony');
eq('Sony K-65S30 size', sonyK.screenSizeInches, 65);
eq('Sony K-65S30 series', sonyK.seriesCode, 'S30');

// Hisense / Dawlance / EcoStar / Changhong Ruba
const hisense55 = parseTvIdentity('Hisense 55A6N 55 Inch 4K Smart TV', 'Hisense');
eq('Hisense 55A6N size', hisense55.screenSizeInches, 55);
eq('Hisense 55A6N series', hisense55.seriesCode, 'A6N');
const dawlance43 = parseTvIdentity('Dawlance 43 Inch 4K UHD Google TV 43E3A', 'Dawlance');
eq('Dawlance 43E3A size', dawlance43.screenSizeInches, 43);
eq('Dawlance 43E3A series', dawlance43.seriesCode, 'E3A');
const ecostar = parseTvIdentity('EcoStar CX-43U872 43 Inch Smart LED TV', 'EcoStar');
eq('EcoStar CX-43U872 size', ecostar.screenSizeInches, 43);
eq('EcoStar CX-43U872 series', ecostar.seriesCode, 'U872');
const ruba = parseTvIdentity('Changhong Ruba L43G7 43 Inch LED TV', 'Changhong Ruba');
eq('Changhong Ruba L43G7 size', ruba.screenSizeInches, 43);
eq('Changhong Ruba L43G7 series', ruba.seriesCode, 'G7');

// Conflicting embedded vs explicit size -> safe null (never guess!)
const conflict = parseTvIdentity('TCL 50 Inch 43S59K QLED TV', 'TCL');
eq('Conflicting sizes return null', conflict.screenSizeInches, null);

// Accessory guard
const mount = parseTvIdentity('Universal TV Wall Mount Bracket 32-65 Inch', null);
eq('Wall mount flagged as accessory', mount.isAccessory, true);
eq('Wall mount parentGroupKey null', mount.parentGroupKey, null);

// Double-single-quote inch syntax (85'')
const tcl85 = parseTvIdentity("TCL 85P8L 85'' Premium Mini QLED TV 4K UHD Smart Android TV (2026)", 'TCL');
eq('TCL 85P8L size', tcl85.screenSizeInches, 85);
eq('TCL 85P8L series', tcl85.seriesCode, 'P8L');

// Helper & canonicalVariantKey integration
eq('extractTvSizeInchesFromVariant from pill', extractTvSizeInchesFromVariant({ name: '43"' }), 43);
eq('canonicalVariantKey for 43"', buildCanonicalVariantKey({ name: '43"' }, 'tvs').key, '43in');
eq('canonicalVariantKey for 32S51K', buildCanonicalVariantKey({ name: 'Default', model_number: '32S51K' }, 'tvs').displayLabel, '32"');

console.log(`Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

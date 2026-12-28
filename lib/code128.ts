// Code 128, sets B and C. Six bar/space widths for every value 0–105, in order.
const WIDTHS = "212222222122222221121223121322131222122213122312132212221213221312231212112232122132122231113222123122123221223211221132221231213212223112312131311222321122321221312212322112322211212123212321232121111323131123131321112313132113132311211313231113231311112133112331132131113123113321133121313121211331231131213113213311213131311123311321331121312113312311332111314111221411431111111224111422121124121421141122141221112214112412122114122411142112142211241211221114413111241112134111111242121142121241114212124112124211411212421112421211212141214121412121111143111341131141114113114311411113411311113141114131311141411131211412211214211232";
const STOP = "2331112";

/** Alternating bar and space widths in modules, starting with a bar. Quiet zones are left to the caller. */
export function code128(text: string): number[] {
  if (!/^[\x20-\x7e]+$/.test(text)) throw new RangeError("Code 128 B");
  const values = [104];
  // Six or more digits go in pairs (set C). The code gets shorter, so each line can be wider on the label.
  text.split(/((?:\d\d){3,})/).forEach((part, index, parts) => {
    if (index % 2) values.push(99, ...Array.from(part.match(/\d\d/g)!, Number), ...(parts[index + 1] ? [100] : []));
    else values.push(...Array.from(part, char => char.charCodeAt(0) - 32));
  });
  const check = values.reduce((sum, value, index) => sum + value * Math.max(1, index), 0) % 103;
  return Array.from([...values, check].map(value => WIDTHS.slice(value * 6, value * 6 + 6)).join("") + STOP, Number);
}

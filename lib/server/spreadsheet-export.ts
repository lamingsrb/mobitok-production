import { deflateRawSync } from "node:zlib";

// Excel tabela sa jednim listom, bez dodatnih paketa:
// - buildXls: Excel 97-2003 (BIFF8 "Workbook" tok u OLE2/CFB fajlu), kakav pravi i Excel;
// - buildXlsx: Office Open XML paket (zip preko node:zlib).
// Tekst ide kroz tabelu deljenih tekstova (SST, UTF-16), pa šđčćž ostaju ispravni.

/** Ćelija: tekst, konačan broj ili prazno (prazne ćelije se ne upisuju). */
export type SheetCell = string | number | null | undefined;
/** Širina je u znakovima, kao u Excelu. */
export type SheetColumn = { readonly header: string; readonly width: number };
export type SheetTable = {
  readonly sheetName: string;
  readonly columns: readonly SheetColumn[];
  readonly rows: readonly (readonly SheetCell[])[];
};

/** Excel 97-2003 (.xls) list prima najviše 65.536 redova, zajedno sa zaglavljem. */
export const XLS_MAX_ROWS = 65_536;
/** Excel (.xlsx) list prima najviše 1.048.576 redova, zajedno sa zaglavljem. */
export const XLSX_MAX_ROWS = 1_048_576;

const MAX_COLUMNS = 256;
const MAX_TEXT_LENGTH = 32_767;
const INVALID_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Cs}/u;
const INVALID_SHEET_NAME = /[\\/?*[\]:]|^'|'$/;
const countFormat = new Intl.NumberFormat("sr-Latn-RS");

/** Tabela ne staje u izabrani format; poruka je namenjena korisniku. */
export class SpreadsheetLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpreadsheetLimitError";
  }
}

function checkText(text: string) {
  if (text.length > MAX_TEXT_LENGTH) throw new Error("Tekst u ćeliji je duži od 32.767 znakova.");
  if (INVALID_TEXT.test(text)) throw new Error("Tekst u ćeliji sadrži nedozvoljen kontrolni znak.");
}

function checkTable(table: SheetTable, maxRows: number, formatLabel: string) {
  const { sheetName, columns, rows } = table;
  if (!sheetName || sheetName.length > 31 || INVALID_SHEET_NAME.test(sheetName) || INVALID_TEXT.test(sheetName))
    throw new Error("Naziv lista nije ispravan.");
  if (!columns.length || columns.length > MAX_COLUMNS) throw new Error("Broj kolona nije ispravan.");
  const total = rows.length + 1;
  if (total > maxRows) {
    throw new SpreadsheetLimitError(
      `${formatLabel} prima najviše ${countFormat.format(maxRows)} redova, ` +
      `a izvoz ima ${countFormat.format(total)} sa zaglavljem.`,
    );
  }
  for (const column of columns) {
    checkText(column.header);
    if (!(column.width > 0 && column.width <= 255)) throw new Error("Širina kolone nije ispravna.");
  }
  for (const row of rows) {
    if (row.length > columns.length) throw new Error("Red ima više ćelija od broja kolona.");
    for (const cell of row) {
      if (typeof cell === "string") checkText(cell);
      else if (typeof cell === "number") {
        if (!Number.isFinite(cell)) throw new Error("Broj u ćeliji nije konačan.");
      } else if (cell !== null && cell !== undefined) throw new Error("Vrednost ćelije nije podržana.");
    }
  }
}

const isBlank = (cell: SheetCell): cell is null | undefined | "" => cell === null || cell === undefined || cell === "";
const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

function latin1(text: string) {
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) > 0xff) return false;
  return true;
}

class ByteWriter {
  bytes: Uint8Array<ArrayBuffer>;
  private view: DataView;
  length = 0;

  constructor(capacity: number) {
    this.bytes = new Uint8Array(Math.max(1024, capacity));
    this.view = new DataView(this.bytes.buffer);
  }

  private reserve(size: number) {
    const needed = this.length + size;
    if (needed <= this.bytes.length) return;
    let capacity = this.bytes.length * 2;
    while (capacity < needed) capacity *= 2;
    const next = new Uint8Array(capacity);
    next.set(this.bytes.subarray(0, this.length));
    this.bytes = next;
    this.view = new DataView(next.buffer);
  }

  u8(value: number) {
    this.reserve(1);
    this.bytes[this.length++] = value;
  }

  u16(value: number) {
    this.reserve(2);
    this.view.setUint16(this.length, value, true);
    this.length += 2;
  }

  u32(value: number) {
    this.reserve(4);
    this.view.setUint32(this.length, value >>> 0, true);
    this.length += 4;
  }

  f64(value: number) {
    this.reserve(8);
    this.view.setFloat64(this.length, value, true);
    this.length += 8;
  }

  /** Znakovi text[from, to): jedan bajt (Latin-1) ili UTF-16LE. */
  chars(text: string, from: number, to: number, wide: boolean) {
    this.reserve((to - from) * (wide ? 2 : 1));
    if (wide) {
      for (let index = from; index < to; index++) {
        this.view.setUint16(this.length, text.charCodeAt(index), true);
        this.length += 2;
      }
    } else {
      for (let index = from; index < to; index++) this.bytes[this.length++] = text.charCodeAt(index);
    }
  }

  setU16(offset: number, value: number) {
    this.view.setUint16(offset, value, true);
  }

  setU32(offset: number, value: number) {
    this.view.setUint32(offset, value >>> 0, true);
  }

  result(): Uint8Array<ArrayBuffer> {
    return this.bytes.slice(0, this.length);
  }
}

// ---------------------------------------------------------------------------
// Excel 97-2003 (BIFF8)

const BIFF_MAX_RECORD = 8224;
const DEFAULT_CELL_XF = 15;
// Calibri 11 i red od 15 pt, kao u primeru koji Calculus prihvata.
const FONT_NAME = "Calibri";
const FONT_HEIGHT = 220;
const ROW_HEIGHT = 300;
const RK_MIN = -0x20000000;
const RK_MAX = 0x1fffffff;

/** Upisuje jedan BIFF zapis i vraća njegov početak u toku. */
function record(w: ByteWriter, id: number, body?: (w: ByteWriter) => void): number {
  const start = w.length;
  w.u16(id);
  w.u16(0);
  body?.(w);
  const size = w.length - start - 4;
  if (size > BIFF_MAX_RECORD) throw new Error(`BIFF zapis 0x${id.toString(16)} je veći od ${BIFF_MAX_RECORD} bajtova.`);
  w.setU16(start + 2, size);
  return start;
}

function bof(w: ByteWriter, type: number) {
  record(w, 0x0809, (w) => {
    w.u16(0x0600); // BIFF8
    w.u16(type);
    w.u16(0x0dbb);
    w.u16(0x07cc);
    w.u32(0);
    w.u32(0x06);
  });
}

function shortText(w: ByteWriter, text: string) {
  const wide = !latin1(text);
  w.u8(text.length);
  w.u8(wide ? 1 : 0);
  w.chars(text, 0, text.length, wide);
}

function xf(w: ByteWriter, font: number, typeAndParent: number, usedAttributes: number) {
  record(w, 0x00e0, (w) => {
    w.u16(font);
    w.u16(0); // General
    w.u16(typeAndParent);
    w.u8(0x20); // poravnanje dole
    w.u8(0);
    w.u8(0);
    w.u8(usedAttributes);
    w.u32(0);
    w.u32(0);
    w.u16(0x20c0); // automatske boje
  });
}

type SharedStrings = { index: Map<string, number>; list: string[]; references: number };

function collectStrings(rowCount: number, rowAt: (row: number) => readonly SheetCell[]): SharedStrings {
  const index = new Map<string, number>();
  const list: string[] = [];
  let references = 0;
  for (let row = 0; row < rowCount; row++) {
    for (const cell of rowAt(row)) {
      if (typeof cell !== "string" || cell === "") continue;
      references++;
      if (!index.has(cell)) {
        index.set(cell, list.length);
        list.push(cell);
      }
    }
  }
  return { index, list, references };
}

/** SST sa CONTINUE zapisima i EXTSST indeksom, po pravilima koja koristi Excel. */
function writeSharedStrings(w: ByteWriter, strings: SharedStrings) {
  const perBucket = Math.max(8, Math.ceil(strings.list.length / 128));
  const buckets: { position: number; offset: number }[] = [];
  let recordStart = w.length;
  w.u16(0x00fc);
  w.u16(0);
  w.u32(strings.references);
  w.u32(strings.list.length);
  const close = () => w.setU16(recordStart + 2, w.length - recordStart - 4);
  const free = () => BIFF_MAX_RECORD - (w.length - recordStart - 4);
  const continueRecord = () => {
    close();
    recordStart = w.length;
    w.u16(0x003c);
    w.u16(0);
  };

  strings.list.forEach((text, position) => {
    const wide = !latin1(text);
    const unit = wide ? 2 : 1;
    const length = text.length;
    // Zaglavlje niza i prvi znak (ili ceo surogatni par) ostaju u istom zapisu.
    const leading = length === 0 ? 0 : wide && length > 1 && isHighSurrogate(text.charCodeAt(0)) ? 2 : 1;
    if (free() < 3 + leading * unit) continueRecord();
    if (position % perBucket === 0) buckets.push({ position: w.length, offset: w.length - recordStart });
    w.u16(length);
    w.u8(wide ? 1 : 0);
    let done = 0;
    while (done < length) {
      let take = Math.min(Math.floor(free() / unit), length - done);
      if (take > 0 && take < length - done && isHighSurrogate(text.charCodeAt(done + take - 1))) take -= 1;
      if (take > 0) {
        w.chars(text, done, done + take, wide);
        done += take;
      }
      if (done < length) {
        continueRecord();
        w.u8(wide ? 1 : 0); // nastavak niza počinje oznakom kodiranja
      }
    }
  });
  close();

  record(w, 0x00ff, (w) => {
    w.u16(perBucket);
    for (const bucket of buckets) {
      w.u32(bucket.position);
      w.u16(bucket.offset);
      w.u16(0);
    }
  });
}

function writeGlobals(w: ByteWriter, sheetName: string, strings: SharedStrings) {
  bof(w, 0x0005);
  record(w, 0x00e1, (w) => w.u16(0x04b0)); // INTERFACEHDR
  record(w, 0x00c1, (w) => w.u16(0)); // MMS
  record(w, 0x00e2); // INTERFACEEND
  record(w, 0x0042, (w) => w.u16(0x04b0)); // CODEPAGE: UTF-16
  record(w, 0x0161, (w) => w.u16(0)); // DSF
  record(w, 0x013d, (w) => w.u16(1)); // TABID
  record(w, 0x009c, (w) => w.u16(14)); // FNGROUPCOUNT
  record(w, 0x0019, (w) => w.u16(0)); // WINDOWPROTECT
  record(w, 0x0012, (w) => w.u16(0)); // PROTECT
  record(w, 0x0013, (w) => w.u16(0)); // PASSWORD
  record(w, 0x01af, (w) => w.u16(0)); // PROT4REV
  record(w, 0x01bc, (w) => w.u16(0)); // PROT4REVPASS
  record(w, 0x003d, (w) => { // WINDOW1
    for (const value of [0, 0, 0x7080, 0x2e95, 0x0038, 0, 0, 1, 600]) w.u16(value);
  });
  record(w, 0x0040, (w) => w.u16(0)); // BACKUP
  record(w, 0x008d, (w) => w.u16(0)); // HIDEOBJ
  record(w, 0x0022, (w) => w.u16(0)); // DATEMODE: 1900
  record(w, 0x000e, (w) => w.u16(1)); // PRECISION
  record(w, 0x01b7, (w) => w.u16(0)); // REFRESHALL
  record(w, 0x00da, (w) => w.u16(0)); // BOOKBOOL
  // Indeksi fontova 0-3; indeks 4 BIFF preskače.
  for (let font = 0; font < 4; font++) {
    record(w, 0x0031, (w) => {
      w.u16(FONT_HEIGHT);
      w.u16(0);
      w.u16(0x7fff);
      w.u16(400);
      w.u16(0);
      w.u8(0);
      w.u8(2); // swiss
      w.u8(238); // srednjoevropski skup znakova
      w.u8(0);
      shortText(w, FONT_NAME);
    });
  }
  // XF 0-14 su stilski zapisi koje Excel očekuje, XF 15 je podrazumevani format ćelije.
  xf(w, 0, 0xfff5, 0x00);
  for (const font of [1, 1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) xf(w, font, 0xfff5, 0xf4);
  xf(w, 0, 0x0001, 0x00);
  record(w, 0x0293, (w) => { // STYLE: ugrađeni "Normal"
    w.u16(0x8000);
    w.u8(0);
    w.u8(0xff);
  });
  record(w, 0x0160, (w) => w.u16(1)); // USESELFS
  let sheetOffsetAt = 0;
  record(w, 0x0085, (w) => { // BOUNDSHEET
    sheetOffsetAt = w.length;
    w.u32(0);
    w.u8(0);
    w.u8(0);
    shortText(w, sheetName);
  });
  writeSharedStrings(w, strings);
  record(w, 0x000a); // EOF
  return sheetOffsetAt;
}

function writeCells(w: ByteWriter, row: number, cells: readonly SheetCell[], strings: SharedStrings) {
  for (let column = 0; column < cells.length; column++) {
    const cell = cells[column];
    if (isBlank(cell)) continue;
    if (typeof cell === "number") {
      if (Number.isInteger(cell) && cell >= RK_MIN && cell <= RK_MAX) {
        // RK: ceo broj u 30 bita, kao što Excel upisuje šifre artikala.
        w.u16(0x027e);
        w.u16(10);
        w.u16(row);
        w.u16(column);
        w.u16(DEFAULT_CELL_XF);
        w.u32((cell * 4) | 2);
      } else {
        w.u16(0x0203); // NUMBER
        w.u16(14);
        w.u16(row);
        w.u16(column);
        w.u16(DEFAULT_CELL_XF);
        w.f64(cell);
      }
    } else {
      w.u16(0x00fd); // LABELSST
      w.u16(10);
      w.u16(row);
      w.u16(column);
      w.u16(DEFAULT_CELL_XF);
      w.u32(strings.index.get(cell)!);
    }
  }
}

function writeSheet(w: ByteWriter, table: SheetTable, rowAt: (row: number) => readonly SheetCell[], strings: SharedStrings) {
  const rowCount = table.rows.length + 1;
  const firstColumns = new Int16Array(rowCount).fill(-1);
  const lastColumns = new Int16Array(rowCount).fill(-1);
  let firstRow = -1;
  let lastRow = -1;
  let firstColumn = MAX_COLUMNS;
  let lastColumn = -1;
  let blocks = 0;
  let lastBlock = -1;
  for (let row = 0; row < rowCount; row++) {
    const cells = rowAt(row);
    for (let column = 0; column < cells.length; column++) {
      if (isBlank(cells[column])) continue;
      if (firstColumns[row] < 0) firstColumns[row] = column;
      lastColumns[row] = column;
    }
    if (firstColumns[row] < 0) continue;
    if (firstRow < 0) firstRow = row;
    lastRow = row;
    firstColumn = Math.min(firstColumn, firstColumns[row]);
    lastColumn = Math.max(lastColumn, lastColumns[row]);
    if (row >> 5 !== lastBlock) {
      lastBlock = row >> 5;
      blocks++;
    }
  }
  const used = firstRow >= 0;

  bof(w, 0x0010);
  let defaultWidthAt = 0;
  let blockTableAt = 0;
  record(w, 0x020b, (w) => { // INDEX
    w.u32(0);
    w.u32(used ? firstRow : 0);
    w.u32(lastRow + 1);
    defaultWidthAt = w.length;
    w.u32(0);
    blockTableAt = w.length;
    for (let block = 0; block < blocks; block++) w.u32(0);
  });
  record(w, 0x0225, (w) => { // DEFAULTROWHEIGHT
    w.u16(0);
    w.u16(ROW_HEIGHT);
  });
  record(w, 0x0081, (w) => w.u16(0x04c1)); // WSBOOL
  w.setU32(defaultWidthAt, record(w, 0x0055, (w) => w.u16(8))); // DEFCOLWIDTH
  table.columns.forEach((column, index) => {
    record(w, 0x007d, (w) => { // COLINFO
      w.u16(index);
      w.u16(index);
      w.u16(Math.round(column.width * 256));
      w.u16(DEFAULT_CELL_XF);
      w.u16(0x0002);
      w.u16(0);
    });
  });
  record(w, 0x0200, (w) => { // DIMENSIONS
    w.u32(used ? firstRow : 0);
    w.u32(lastRow + 1);
    w.u16(used ? firstColumn : 0);
    w.u16(lastColumn + 1);
    w.u16(0);
  });

  // Blokovi od 32 reda: ROW zapisi, ćelije, pa DBCELL sa pomerajima (kao Excel).
  let block = 0;
  for (let start = 0; start < rowCount; start += 32) {
    const rows: number[] = [];
    for (let row = start; row < Math.min(start + 32, rowCount); row++) if (firstColumns[row] >= 0) rows.push(row);
    if (!rows.length) continue;
    const rowsAt = w.length;
    for (const row of rows) {
      w.u16(0x0208); // ROW
      w.u16(16);
      w.u16(row);
      w.u16(firstColumns[row]);
      w.u16(lastColumns[row] + 1);
      w.u16(ROW_HEIGHT);
      w.u16(0);
      w.u16(0);
      w.u32(0x000f0100);
    }
    const cellsAt: number[] = [];
    for (const row of rows) {
      cellsAt.push(w.length);
      writeCells(w, row, rowAt(row), strings);
    }
    const dbCellAt = w.length;
    record(w, 0x00d7, (w) => { // DBCELL
      w.u32(dbCellAt - rowsAt);
      let previous = rowsAt + 20;
      for (const at of cellsAt) {
        w.u16(at - previous);
        previous = at;
      }
    });
    w.setU32(blockTableAt + 4 * block++, dbCellAt);
  }

  record(w, 0x023e, (w) => { // WINDOW2: aktivan list
    for (const value of [0x06b6, 0, 0, 0x40, 0, 0, 0, 0, 0]) w.u16(value);
  });
  record(w, 0x000a); // EOF
}

const SECTOR = 512;
const MINI_STREAM_CUTOFF = 4096;
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const NOSTREAM = 0xffffffff;

function directoryEntry(view: DataView, at: number, name: string, type: number, child: number, start: number, size: number) {
  for (let index = 0; index < name.length; index++) view.setUint16(at + 2 * index, name.charCodeAt(index), true);
  view.setUint16(at + 64, (name.length + 1) * 2, true);
  view.setUint8(at + 66, type);
  view.setUint8(at + 67, 1); // crno
  view.setUint32(at + 68, NOSTREAM, true);
  view.setUint32(at + 72, NOSTREAM, true);
  view.setUint32(at + 76, child, true);
  view.setUint32(at + 116, start, true);
  view.setUint32(at + 120, size, true);
}

/** OLE2/CFB v3 (sektori od 512 bajtova) sa jednim tokom; DIFAT sektori kada FAT pređe 109 sektora. */
function compoundFile(stream: Uint8Array, streamName: string): Uint8Array<ArrayBuffer> {
  // Tok kraći od 4096 bajtova pripadao bi mini-toku; dopuna nulama posle EOF zapisa to izbegava.
  const size = Math.max(stream.length, MINI_STREAM_CUTOFF);
  const dataSectors = Math.ceil(size / SECTOR);
  let fatSectors = 0;
  let difatSectors = 0;
  for (;;) {
    const total = dataSectors + 1 + fatSectors + difatSectors;
    const fat = Math.ceil(total / 128);
    const difat = fat > 109 ? Math.ceil((fat - 109) / 127) : 0;
    if (fat === fatSectors && difat === difatSectors) break;
    fatSectors = fat;
    difatSectors = difat;
  }
  const directory = dataSectors;
  const fatStart = directory + 1;
  const difatStart = fatStart + fatSectors;
  const sectors = difatStart + difatSectors;
  const out = new Uint8Array(SECTOR * (sectors + 1));
  const view = new DataView(out.buffer);
  const put = (offset: number, value: number) => view.setUint32(offset, value >>> 0, true);

  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(24, 0x003e, true);
  view.setUint16(26, 0x0003, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  put(44, fatSectors);
  put(48, directory);
  put(56, MINI_STREAM_CUTOFF);
  put(60, ENDOFCHAIN);
  put(64, 0);
  put(68, difatSectors ? difatStart : ENDOFCHAIN);
  put(72, difatSectors);
  for (let index = 0; index < 109; index++) put(76 + 4 * index, index < fatSectors ? fatStart + index : FREESECT);

  out.set(stream, SECTOR);

  const directoryAt = SECTOR * (directory + 1);
  directoryEntry(view, directoryAt, "Root Entry", 5, 1, ENDOFCHAIN, 0);
  directoryEntry(view, directoryAt + 128, streamName, 2, NOSTREAM, 0, size);
  for (const entry of [2, 3]) {
    put(directoryAt + 128 * entry + 68, NOSTREAM);
    put(directoryAt + 128 * entry + 72, NOSTREAM);
    put(directoryAt + 128 * entry + 76, NOSTREAM);
  }

  const fatAt = SECTOR * (fatStart + 1);
  for (let sector = 0; sector < fatSectors * 128; sector++) put(fatAt + 4 * sector, FREESECT);
  for (let sector = 0; sector < dataSectors; sector++) put(fatAt + 4 * sector, sector + 1 < dataSectors ? sector + 1 : ENDOFCHAIN);
  put(fatAt + 4 * directory, ENDOFCHAIN);
  for (let index = 0; index < fatSectors; index++) put(fatAt + 4 * (fatStart + index), FATSECT);
  for (let index = 0; index < difatSectors; index++) put(fatAt + 4 * (difatStart + index), DIFSECT);

  for (let index = 0; index < difatSectors; index++) {
    const at = SECTOR * (difatStart + index + 1);
    for (let slot = 0; slot < 127; slot++) {
      const fat = 109 + 127 * index + slot;
      put(at + 4 * slot, fat < fatSectors ? fatStart + fat : FREESECT);
    }
    put(at + 508, index + 1 < difatSectors ? difatStart + index + 1 : ENDOFCHAIN);
  }
  return out;
}

/** Excel 97-2003 (.xls) fajl sa jednim listom: zaglavlje pa redovi tabele. */
export function buildXls(table: SheetTable): Uint8Array<ArrayBuffer> {
  checkTable(table, XLS_MAX_ROWS, "Excel 97-2003 (.xls)");
  const header = table.columns.map((column) => column.header);
  const rowAt = (row: number) => (row === 0 ? header : table.rows[row - 1]);
  const rowCount = table.rows.length + 1;
  const strings = collectStrings(rowCount, rowAt);
  const w = new ByteWriter(64 * 1024 + rowCount * 128);
  const sheetOffsetAt = writeGlobals(w, table.sheetName, strings);
  w.setU32(sheetOffsetAt, w.length);
  writeSheet(w, table, rowAt, strings);
  return compoundFile(w.result(), "Workbook");
}

// ---------------------------------------------------------------------------
// Excel (.xlsx)

const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONSHIP_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function xmlText(text: string) {
  return text.replace(/[&<>"\r]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\r": "&#13;",
  })[character] as string);
}

function columnName(index: number) {
  let name = "";
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  }
  return name;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array) {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index++) crc = CRC_TABLE[(crc ^ data[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Zip arhiva sa deflate stavkama (bez ZIP64; dovoljno za list do 1.048.576 redova ovog izvoza). */
function zip(entries: readonly { name: string; data: Uint8Array }[], modified: Date): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const year = Math.min(Math.max(modified.getUTCFullYear(), 1980), 2107);
  const time = (modified.getUTCHours() << 11) | (modified.getUTCMinutes() << 5) | (modified.getUTCSeconds() >> 1);
  const date = ((year - 1980) << 9) | ((modified.getUTCMonth() + 1) << 5) | modified.getUTCDate();
  const files = entries.map((entry) => ({
    name: encoder.encode(entry.name),
    crc: crc32(entry.data),
    size: entry.data.length,
    packed: deflateRawSync(entry.data, { level: 6 }),
  }));
  const localSize = files.reduce((sum, file) => sum + 30 + file.name.length + file.packed.length, 0);
  const centralSize = files.reduce((sum, file) => sum + 46 + file.name.length, 0);
  if (localSize + centralSize > 0xffffffff) throw new SpreadsheetLimitError("Fajl je prevelik za .xlsx izvoz.");
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];
  let at = 0;
  for (const file of files) {
    offsets.push(at);
    view.setUint32(at, 0x04034b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 0, true);
    view.setUint16(at + 8, 8, true);
    view.setUint16(at + 10, time, true);
    view.setUint16(at + 12, date, true);
    view.setUint32(at + 14, file.crc, true);
    view.setUint32(at + 18, file.packed.length, true);
    view.setUint32(at + 22, file.size, true);
    view.setUint16(at + 26, file.name.length, true);
    view.setUint16(at + 28, 0, true);
    out.set(file.name, at + 30);
    out.set(file.packed, at + 30 + file.name.length);
    at += 30 + file.name.length + file.packed.length;
  }
  const centralAt = at;
  files.forEach((file, index) => {
    view.setUint32(at, 0x02014b50, true);
    view.setUint16(at + 4, 20, true);
    view.setUint16(at + 6, 20, true);
    view.setUint16(at + 8, 0, true);
    view.setUint16(at + 10, 8, true);
    view.setUint16(at + 12, time, true);
    view.setUint16(at + 14, date, true);
    view.setUint32(at + 16, file.crc, true);
    view.setUint32(at + 20, file.packed.length, true);
    view.setUint32(at + 24, file.size, true);
    view.setUint16(at + 28, file.name.length, true);
    view.setUint32(at + 38, 0, true);
    view.setUint32(at + 42, offsets[index], true);
    out.set(file.name, at + 46);
    at += 46 + file.name.length;
  });
  view.setUint32(at, 0x06054b50, true);
  view.setUint16(at + 8, files.length, true);
  view.setUint16(at + 10, files.length, true);
  view.setUint32(at + 12, at - centralAt, true);
  view.setUint32(at + 16, centralAt, true);
  return out;
}

/** Excel (.xlsx) fajl sa istim listom kao buildXls; tekst ide kroz sharedStrings.xml. */
export function buildXlsx(table: SheetTable, { modified = new Date() }: { modified?: Date } = {}): Uint8Array<ArrayBuffer> {
  checkTable(table, XLSX_MAX_ROWS, "Excel (.xlsx)");
  const header = table.columns.map((column) => column.header);
  const letters = table.columns.map((_, index) => columnName(index));
  const shared = new Map<string, number>();
  const sharedList: string[] = [];
  let references = 0;
  let lastRow = 0;
  let lastColumn = -1;
  const rowsXml: string[] = [];
  for (let row = 0; row <= table.rows.length; row++) {
    const cells = row === 0 ? header : table.rows[row - 1];
    let xml = "";
    for (let column = 0; column < cells.length; column++) {
      const cell = cells[column];
      if (isBlank(cell)) continue;
      const reference = letters[column] + (row + 1);
      if (typeof cell === "number") {
        xml += `<c r="${reference}"><v>${String(cell)}</v></c>`;
      } else {
        let index = shared.get(cell);
        if (index === undefined) {
          index = sharedList.length;
          shared.set(cell, index);
          sharedList.push(cell);
        }
        references++;
        xml += `<c r="${reference}" t="s"><v>${index}</v></c>`;
      }
      lastColumn = Math.max(lastColumn, column);
    }
    if (xml) {
      rowsXml.push(`<row r="${row + 1}">${xml}</row>`);
      lastRow = row + 1;
    }
  }
  const dimension = lastColumn < 0 ? "A1" : `A1:${letters[lastColumn]}${lastRow}`;
  const columnsXml = table.columns
    .map((column, index) => `<col min="${index + 1}" max="${index + 1}" width="${column.width}" customWidth="1"/>`)
    .join("");
  const sheet = `${XML_HEADER}<worksheet xmlns="${MAIN_NS}" xmlns:r="${RELATIONSHIP_NS}">` +
    `<dimension ref="${dimension}"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/><cols>${columnsXml}</cols>` +
    `<sheetData>${rowsXml.join("")}</sheetData></worksheet>`;
  const sharedStrings = `${XML_HEADER}<sst xmlns="${MAIN_NS}" count="${references}" uniqueCount="${sharedList.length}">` +
    sharedList.map((text) => `<si><t${/^\s|\s$/.test(text) ? ' xml:space="preserve"' : ""}>${xmlText(text)}</t></si>`).join("") +
    "</sst>";
  const workbook = `${XML_HEADER}<workbook xmlns="${MAIN_NS}" xmlns:r="${RELATIONSHIP_NS}">` +
    `<bookViews><workbookView/></bookViews><sheets><sheet name="${xmlText(table.sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const styles = `${XML_HEADER}<styleSheet xmlns="${MAIN_NS}">` +
    `<fonts count="1"><font><sz val="11"/><name val="${FONT_NAME}"/><family val="2"/><charset val="238"/></font></fonts>` +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const contentTypes = `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
    "</Types>";
  const rootRelationships = `${XML_HEADER}<Relationships xmlns="${PACKAGE_NS}">` +
    `<Relationship Id="rId1" Type="${RELATIONSHIP_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbookRelationships = `${XML_HEADER}<Relationships xmlns="${PACKAGE_NS}">` +
    `<Relationship Id="rId1" Type="${RELATIONSHIP_NS}/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="${RELATIONSHIP_NS}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId3" Type="${RELATIONSHIP_NS}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
  const encoder = new TextEncoder();
  return zip([
    { name: "[Content_Types].xml", data: encoder.encode(contentTypes) },
    { name: "_rels/.rels", data: encoder.encode(rootRelationships) },
    { name: "xl/workbook.xml", data: encoder.encode(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: encoder.encode(workbookRelationships) },
    { name: "xl/styles.xml", data: encoder.encode(styles) },
    { name: "xl/sharedStrings.xml", data: encoder.encode(sharedStrings) },
    { name: "xl/worksheets/sheet1.xml", data: encoder.encode(sheet) },
  ], modified);
}

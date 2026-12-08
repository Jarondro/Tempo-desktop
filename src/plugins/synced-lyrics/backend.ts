import { net } from 'electron';

import { createBackend } from '@/utils';

type ChineseConvertMode =
  | 'simplifiedToTraditional'
  | 'traditionalToSimplified';

const hasJapaneseKana = (text: string) => /[\u3040-\u30FF\u31F0-\u31FF]/.test(text);
const hasKorean = (text: string) => /[ㄱ-ㅎㅏ-ㅣ가-힣]/.test(text);
const hasChinese = (text: string) => /[\u4E00-\u9FFF]/.test(text);
const hasThai = (text: string) => /[\u0E00-\u0E7F]/.test(text);
const hasBengali = (text: string) => /[\u0980-\u09FF]/.test(text);
const hasHindi = (text: string) => /[\u0900-\u097F]/.test(text);

let kuroshiroPromise: Promise<{
  convert: (
    text: string,
    opts: { to: 'romaji'; mode: 'spaced' },
  ) => Promise<string>;
}> | null = null;

async function getKuroshiro() {
  if (!kuroshiroPromise) {
    kuroshiroPromise = (async () => {
      const [{ default: Kuroshiro }, { default: KuromojiAnalyzer }] =
        await Promise.all([
          import('kuroshiro'),
          import('kuroshiro-analyzer-kuromoji'),
        ]);
      const instance = new Kuroshiro();
      await instance.init(
        new KuromojiAnalyzer({
          dictPath: 'https://cdn.jsdelivr.net/npm/kuromoji@0.1.2/dict/',
        }),
      );
      return instance;
    })();
  }
  return kuroshiroPromise;
}

let thaiSegmenter: Intl.Segmenter | null | undefined;
function getThaiSegmenter() {
  if (thaiSegmenter === undefined) {
    thaiSegmenter = Intl.Segmenter.supportedLocalesOf('th').includes('th')
      ? new Intl.Segmenter('th', { granularity: 'word' })
      : null;
  }
  return thaiSegmenter;
}

async function romanizeInBackend(line: string): Promise<string> {
  let result = line;

  if (hasJapaneseKana(result)) {
    try {
      const kuroshiro = await getKuroshiro();
      result =
        (await kuroshiro.convert(result, { to: 'romaji', mode: 'spaced' })) ??
        result;
    } catch {
      // Keep original line on analyzer error.
    }
  }

  if (hasKorean(result)) {
    const [{ romanize: esHangulRomanize }, { default: hanja }] =
      await Promise.all([import('es-hangul'), import('hanja')]);
    result = esHangulRomanize(hanja.translate(result, 'SUBSTITUTION'));
  }

  if (hasChinese(result)) {
    const { pinyin } = await import('pinyin-pro');
    result = result.replaceAll(/[\u4E00-\u9FFF]+/g, (match) =>
      pinyin(match, { separator: ' ' }),
    );
  }

  if (hasThai(result)) {
    const { romanize: romanizeThaiFrag } = await import('@dehoist/romanize-thai');
    const segmenter = getThaiSegmenter();
    if (!segmenter) {
      result = romanizeThaiFrag(result);
    } else {
      result = Array.from(segmenter.segment(result))
        .map((segment) =>
          segment.isWordLike
            ? romanizeThaiFrag(segment.segment)
            : segment.segment.trim(),
        )
        .join(' ')
        .trim();
    }
  }

  if (hasBengali(result)) {
    try {
      const { default: Sanscript } = await import('@indic-transliteration/sanscript');
      let out = Sanscript.t(result, 'bengali', 'iast');
      out = out.normalize('NFD');
      out = out.replace(/[\u0300-\u036f]/g, '');
      out = out.replace(/[\u09BC\u09BE-\u09CD]/g, '');
      result = out.toLowerCase();
    } catch {
      // Keep current result.
    }
  }

  if (hasHindi(result)) {
    try {
      const { default: Sanscript } = await import('@indic-transliteration/sanscript');
      const out = Sanscript.t(result, 'devanagari', 'iast')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      result = out.replace(/[^a-zA-Z\s]/g, '') || result;
    } catch {
      // Keep current result.
    }
  }

  return result;
}

async function convertChineseInBackend(
  text: string,
  mode: ChineseConvertMode,
): Promise<string> {
  if (!hasChinese(text)) return text;
  const { sify, tify } = await import('chinese-conv');
  return mode === 'simplifiedToTraditional' ? tify(text) : sify(text);
}

const handlers = {
  // Note: This will only be used for Forbidden headers, e.g. User-Agent, Authority, Cookie, etc.
  // See: https://developer.mozilla.org/en-US/docs/Glossary/Forbidden_request_header
  async fetch(
    url: string,
    init: RequestInit,
  ): Promise<[number, string, Record<string, string>]> {
    const signal = init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000);
    const res = await net.fetch(url, { ...init, signal });
    return [
      res.status,
      await res.text(),
      Object.fromEntries(res.headers.entries()),
    ];
  },
};

export const backend = createBackend({
  start(ctx) {
    ctx.ipc.handle('synced-lyrics:fetch', (url: string, init: RequestInit) =>
      handlers.fetch(url, init),
    );
    ctx.ipc.handle('synced-lyrics:romanize', (line: string) =>
      romanizeInBackend(line),
    );
    ctx.ipc.handle(
      'synced-lyrics:convert-chinese',
      (text: string, mode: ChineseConvertMode) =>
        convertChineseInBackend(text, mode),
    );
  },
  stop(ctx) {
    ctx.ipc.removeHandler('synced-lyrics:fetch');
    ctx.ipc.removeHandler('synced-lyrics:romanize');
    ctx.ipc.removeHandler('synced-lyrics:convert-chinese');
    kuroshiroPromise = null;
  },
});

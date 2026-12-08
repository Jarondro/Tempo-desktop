import { createEffect, createMemo, createSignal, Show } from 'solid-js';

import { config } from '../renderer';
import {
  canonicalize,
  convertChineseCharacter,
  needsChineseConversion,
  romanize,
  simplifyUnicode,
} from '../utils';

interface PlainLyricsProps {
  line: string;
}

export const PlainLyrics = (props: PlainLyricsProps) => {
  const [romanization, setRomanization] = createSignal('');
  const [convertedText, setConvertedText] = createSignal<string | null>(null);

  createEffect(() => {
    const raw = props.line;
    const convertChineseText = config()?.convertChineseCharacter;
    if (
      !convertChineseText ||
      convertChineseText === 'disabled' ||
      !needsChineseConversion(raw)
    ) {
      setConvertedText(null);
      return;
    }
    let cancelled = false;
    convertChineseCharacter(raw, convertChineseText).then((converted) => {
      if (!cancelled) setConvertedText(converted);
    });
    return () => {
      cancelled = true;
    };
  });

  const text = createMemo(() => convertedText() ?? props.line);

  createEffect(() => {
    if (!config()?.romanization) return;

    const input = canonicalize(text());
    let cancelled = false;
    romanize(input).then((result) => {
      if (!cancelled) setRomanization(canonicalize(result));
    });
    return () => {
      cancelled = true;
    };
  });

  return (
    <div
      class={`${
        props.line.match(/^\[.+\]$/s) ? 'lrc-header' : ''
      } text-lyrics description ytmusic-description-shelf-renderer`}
      style={{
        'display': 'flex',
        'flex-direction': 'column',
      }}
    >
      <yt-formatted-string
        text={{
          runs: [{ text: text() }],
        }}
      />
      <Show
        when={
          config()?.romanization &&
          simplifyUnicode(text()) !== simplifyUnicode(romanization())
        }
      >
        <yt-formatted-string
          class="romaji"
          text={{
            runs: [{ text: romanization() }],
          }}
        />
      </Show>
    </div>
  );
};

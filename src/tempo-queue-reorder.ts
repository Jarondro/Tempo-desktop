import type { QueueElement } from '@/types/queue';

const queueSelector = 'ytmusic-player-page #side-panel ytmusic-player-queue';
const entrySelector =
  'ytmusic-player-queue-item, ytmusic-playlist-panel-video-wrapper-renderer';
const nonDragControlSelector =
  'button, input, yt-icon-button, ytmusic-menu-renderer';
const clickControlSelector =
  'a, button, input, [role="button"], yt-icon-button, ytmusic-menu-renderer';

type QueueItem = ReturnType<QueueElement['queue']['getItems']>[number];
type QueueEntry = HTMLElement & {
  data?: NonNullable<
    | QueueItem['playlistPanelVideoRenderer']
    | QueueItem['playlistPanelVideoWrapperRenderer']
  >;
};

function reorderable(entry: QueueEntry) {
  const { data } = entry;
  return (
    data &&
    ('primaryRenderer' in data
      ? data.primaryRenderer.playlistPanelVideoRenderer?.canReorder
      : data.canReorder)
  );
}

type DragRow = {
  entry: QueueEntry;
  data: QueueEntry['data'];
  top: number;
  height: number;
};

function getSlotTop(rows: DragRow[], source: number, target: number): number {
  const origin = rows[source];
  if (target === source) return origin.top;
  if (target < source) return rows[target].top;
  const targetRow = rows[target];
  return targetRow.top + targetRow.height - origin.height;
}

function attachReorder(queue: QueueElement, list: HTMLElement) {
  const entries = () =>
    Array.from(list.children).filter((el): el is QueueEntry =>
      el.matches(entrySelector),
    );
  const events = new AbortController();
  const { signal } = events;
  let gesture:
    | {
        entry: QueueEntry;
        pointerId: number;
        startX: number;
        startY: number;
        x: number;
        y: number;
        isHandle: boolean;
      }
    | undefined;
  let drag:
    | {
        rows: DragRow[];
        scroller: HTMLElement;
        startListTop: number;
        source: number;
        target: number;
        lastTop: number;
        tilt: number;
      }
    | undefined;
  let settle:
    | {
        timer: ReturnType<typeof setTimeout>;
        finalize: (allowCommit: boolean) => void;
      }
    | undefined;
  let dropSlot: HTMLDivElement | null = null;
  let dropSlotFrame = 0;
  let tiltTimer: ReturnType<typeof setTimeout> | undefined;
  let landedTimer: ReturnType<typeof setTimeout> | undefined;
  let landedEntry: QueueEntry | null = null;
  let frame = 0;
  let suppressClick = false;
  let suppressTimer: ReturnType<typeof setTimeout> | undefined;

  function refresh() {
    for (const entry of entries())
      entry.toggleAttribute('data-tempo-queue-row', !!reorderable(entry));
  }

  function shift(entry: QueueEntry, distance: number) {
    if (distance)
      entry.style.setProperty('--tempo-queue-shift', `${distance}px`);
    else entry.style.removeProperty('--tempo-queue-shift');
  }

  function setWave(
    entry: QueueEntry,
    x: number,
    y: number,
    scale: number,
    proximity: number,
  ) {
    if (Math.abs(x) > 0.05)
      entry.style.setProperty('--tempo-wave-x', `${x.toFixed(2)}px`);
    else entry.style.removeProperty('--tempo-wave-x');

    if (Math.abs(y) > 0.05)
      entry.style.setProperty('--tempo-wave-y', `${y.toFixed(2)}px`);
    else entry.style.removeProperty('--tempo-wave-y');

    if (Math.abs(1 - scale) > 0.001)
      entry.style.setProperty('--tempo-wave-scale', scale.toFixed(4));
    else entry.style.removeProperty('--tempo-wave-scale');

    if (proximity > 0.01)
      entry.style.setProperty('--tempo-wave-prox', proximity.toFixed(3));
    else entry.style.removeProperty('--tempo-wave-prox');
  }

  function clearAllWaves(rows: DragRow[]) {
    for (const row of rows) setWave(row.entry, 0, 0, 1, 0);
  }

  function setDragX(entry: QueueEntry, x: number) {
    if (Math.abs(x) > 0.1)
      entry.style.setProperty('--tempo-drag-x', `${x.toFixed(2)}px`);
    else entry.style.removeProperty('--tempo-drag-x');
  }

  function setTilt(entry: QueueEntry, deg: number) {
    if (Math.abs(deg) > 0.04)
      entry.style.setProperty('--tempo-queue-tilt', `${deg.toFixed(2)}deg`);
    else entry.style.removeProperty('--tempo-queue-tilt');
  }

  function clearLanded() {
    clearTimeout(landedTimer);
    landedTimer = undefined;
    if (landedEntry) {
      landedEntry.removeAttribute('data-tempo-queue-landed');
      landedEntry = null;
    }
  }

  function pulseLanded(movedData: QueueEntry['data'], fallbackIndex: number) {
    clearLanded();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    requestAnimationFrame(() => {
      const current = entries();
      const targetEntry =
        (movedData && current.find((el) => el.data === movedData)) ||
        current[fallbackIndex] ||
        null;
      if (!targetEntry) return;
      landedEntry = targetEntry;
      targetEntry.setAttribute('data-tempo-queue-landed', '');
      landedTimer = setTimeout(() => {
        clearLanded();
      }, 480);
    });
  }

  function removeDropSlot() {
    cancelAnimationFrame(dropSlotFrame);
    dropSlotFrame = 0;
    if (dropSlot) {
      dropSlot.remove();
      dropSlot = null;
    }
  }

  function updateDropSlot(slotTop: number, width: number, height: number, show: boolean) {
    if (!dropSlot) {
      dropSlot = document.createElement('div');
      dropSlot.className = 'tempo-queue-drop-slot';
      queue.appendChild(dropSlot);
    }
    const queueRect = queue.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    const x = listRect.left - queueRect.left;
    const y = (listRect.top - queueRect.top) + slotTop;
    dropSlot.style.setProperty('--tempo-slot-x', `${x}px`);
    dropSlot.style.setProperty('--tempo-slot-y', `${y}px`);
    dropSlot.style.setProperty('--tempo-slot-w', `${width}px`);
    dropSlot.style.setProperty('--tempo-slot-h', `${height}px`);
    if (show) {
      if (!dropSlot.hasAttribute('data-visible')) {
        cancelAnimationFrame(dropSlotFrame);
        dropSlotFrame = requestAnimationFrame(() => {
          dropSlotFrame = 0;
          dropSlot?.setAttribute('data-visible', 'true');
        });
      }
    } else {
      cancelAnimationFrame(dropSlotFrame);
      dropSlotFrame = 0;
      dropSlot.removeAttribute('data-visible');
    }
  }

  function flushSettle(allowCommit: boolean) {
    if (!settle) return;
    const current = settle;
    settle = undefined;
    clearTimeout(current.timer);
    current.finalize(allowCommit);
  }

  function updatePreview() {
    frame = 0;
    if (!gesture || !drag) return;

    const { rows, source, scroller, startListTop } = drag;
    const bounds = scroller.getBoundingClientRect();
    const inside =
      gesture.x >= bounds.left &&
      gesture.x <= bounds.right &&
      gesture.y >= bounds.top &&
      gesture.y <= bounds.bottom;
    const edge = inside
      ? Math.min(0, gesture.y - bounds.top - 42) +
        Math.max(0, gesture.y - bounds.bottom + 42)
      : 0;
    const scrollTop = scroller.scrollTop;
    if (edge) scroller.scrollTop += edge / 3;
    if (scroller.scrollTop !== scrollTop) requestPreview();

    const listTop = list.getBoundingClientRect().top;
    const first = rows[0];
    const last = rows[rows.length - 1];
    const origin = rows[source];
    const top = Math.max(
      first.top,
      Math.min(
        last.top + last.height - origin.height,
        origin.top + gesture.y - gesture.startY + startListTop - listTop,
      ),
    );
    shift(origin.entry, top - origin.top);
    const driftX = Math.max(-12, Math.min(12, (gesture.x - gesture.startX) * 0.14));
    setDragX(origin.entry, driftX);

    // Velocity-responsive micro-tilt that levels back to 0° when the pointer pauses.
    const dy = top - drag.lastTop;
    drag.lastTop = top;
    const rawTilt = Math.max(-0.45, Math.min(0.45, dy * 0.032));
    drag.tilt = (drag.tilt * 0.45) + (rawTilt * 0.55);
    setTilt(origin.entry, drag.tilt);
    clearTimeout(tiltTimer);
    tiltTimer = setTimeout(() => {
      if (!drag) return;
      drag.tilt = 0;
      setTilt(origin.entry, 0);
    }, 65);

    const halfHeight = origin.height / 2;
    const center = top + halfHeight;
    let target = source;
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      // Trigger swap slightly earlier (~42% overlap) so rows feel eagerly responsive.
      if (index < source && center < row.top + (row.height * 0.58)) {
        target = index;
        break;
      }
      if (index > source && center > row.top + (row.height * 0.42)) {
        target = index;
      }
    }

    const step =
      rows[source + 1]?.top - origin.top ||
      origin.top - rows[source - 1].top ||
      origin.height + 2;

    if (target !== drag.target) {
      // Offset the intervening rows by the space the dragged row leaves behind.
      const from = Math.min(target, drag.target, source);
      const to = Math.max(target, drag.target, source);
      for (let index = from; index <= to; index += 1) {
        if (index === source) continue;
        const distance =
          index >= target && index < source
            ? step
            : index <= target && index > source
              ? -step
              : 0;
        shift(rows[index].entry, distance);
      }
      drag.target = target;
      updateDropSlot(
        getSlotTop(rows, source, target),
        origin.entry.offsetWidth,
        origin.height,
        true,
      );
    }

    // Continuous magnetic parting wave: nearby rows smoothly push away, tuck aside,
    // and breathe around the dragged song in real time on every frame.
    const slotTop = getSlotTop(rows, source, target);
    const focusCenter = (center * 0.65) + ((slotTop + halfHeight) * 0.35);
    const maxRadius = step * 3.1;
    for (let index = 0; index < rows.length; index += 1) {
      if (index === source) continue;
      const row = rows[index];
      const baseShift =
        index >= target && index < source
          ? step
          : index <= target && index > source
            ? -step
            : 0;
      const visualCenter = row.top + baseShift + (row.height / 2);
      const delta = visualCenter - focusCenter;
      const dist = Math.abs(delta);
      if (dist >= maxRadius) {
        setWave(row.entry, 0, 0, 1, 0);
        continue;
      }
      const t = 1 - (dist / maxRadius);
      const influence = t * t * (3 - (2 * t)); // smoothstep falloff
      const dir = delta >= 0 ? 1 : -1;
      const pushY = dir * 13 * influence;
      const near = Math.max(0, 1 - (dist / (step * 1.75)));
      const nearSmooth = near * near;
      const pushX = 8 * nearSmooth;
      const scale = 1 - (0.028 * nearSmooth);
      setWave(row.entry, pushX, pushY, scale, nearSmooth);
    }
  }

  function requestPreview() {
    if (!frame) frame = requestAnimationFrame(updatePreview);
  }

  function begin() {
    if (!gesture) return;
    clearLanded();
    const { entry, pointerId } = gesture;
    const scroller = list.closest<HTMLElement>('ytmusic-tab-renderer');
    if (!scroller) return;
    const startListTop = list.getBoundingClientRect().top;
    const rows = entries()
      .filter((row) => row.offsetHeight > 0)
      .map((row) => {
        const { top, height } = row.getBoundingClientRect();
        return { entry: row, data: row.data, top: top - startListTop, height };
      });
    const source = rows.findIndex((row) => row.entry === entry);
    if (source < 0 || rows.length < 2) return;
    drag = {
      rows,
      scroller,
      startListTop,
      source,
      target: source,
      lastTop: rows[source].top,
      tilt: 0,
    };
    list.setAttribute('data-tempo-queue-dragging', '');
    entry.setAttribute('data-tempo-queue-dragged', '');
    updateDropSlot(
      rows[source].top,
      rows[source].entry.offsetWidth,
      rows[source].height,
      true,
    );
    // Immediately apply initial magnetic parting around the picked-up song.
    const origin = rows[source];
    const step =
      rows[source + 1]?.top - origin.top ||
      origin.top - rows[source - 1].top ||
      origin.height + 2;
    const originCenter = origin.top + (origin.height / 2);
    const maxRadius = step * 3.1;
    for (let index = 0; index < rows.length; index += 1) {
      if (index === source) continue;
      const row = rows[index];
      const delta = (row.top + (row.height / 2)) - originCenter;
      const dist = Math.abs(delta);
      if (dist >= maxRadius) continue;
      const t = 1 - (dist / maxRadius);
      const influence = t * t * (3 - (2 * t));
      const dir = delta >= 0 ? 1 : -1;
      const near = Math.max(0, 1 - (dist / (step * 1.75)));
      const nearSmooth = near * near;
      setWave(row.entry, 8 * nearSmooth, dir * 13 * influence, 1 - (0.028 * nearSmooth), nearSmooth);
    }
    try {
      list.setPointerCapture(pointerId);
    } catch {
      // Window listeners also receive pointer events without capture.
    }
  }

  function finish(commit: boolean, immediate = false) {
    if (!gesture) return;
    const { entry, pointerId } = gesture;
    gesture = undefined;
    if (!drag) return;

    const { rows, source, target } = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    clearTimeout(tiltTimer);
    tiltTimer = undefined;
    if (list.hasPointerCapture(pointerId))
      list.releasePointerCapture(pointerId);
    suppressClick = true;
    clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => {
      suppressClick = false;
    }, 0);

    const canCommit =
      commit &&
      source !== target &&
      !rows.some(
        (row) =>
          row.entry.parentElement !== list || row.entry.data !== row.data,
      );

    const finalize = (allowCommit: boolean) => {
      list.removeAttribute('data-tempo-queue-dragging');
      list.removeAttribute('data-tempo-queue-settling');
      entry.removeAttribute('data-tempo-queue-dragged');
      entry.removeAttribute('data-tempo-queue-settling');
      setTilt(entry, 0);
      setDragX(entry, 0);
      clearAllWaves(rows);
      for (const row of rows) shift(row.entry, 0);
      removeDropSlot();

      if (
        !allowCommit ||
        !canCommit ||
        rows.some(
          (row) =>
            row.entry.parentElement !== list || row.entry.data !== row.data,
        )
      )
        return;

      const items = queue.queue.getItems();
      const itemIndex = (data: QueueEntry['data']) =>
        items.findIndex(
          (item) =>
            data &&
            (item.playlistPanelVideoRenderer === data ||
              item.playlistPanelVideoWrapperRenderer === data),
        );
      const fromIndex = itemIndex(rows[source].data);
      const toIndex = itemIndex(rows[target].data);
      if (fromIndex >= 0 && toIndex >= 0) {
        queue.dispatch({ type: 'MOVE_ITEM', payload: { fromIndex, toIndex } });
        pulseLanded(rows[source].data, target);
      }
    };

    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    if (immediate || reducedMotion) {
      finalize(canCommit);
      return;
    }

    // Smoothly glide the floating row into the exact target slot while neighbors close back in.
    list.removeAttribute('data-tempo-queue-dragging');
    list.setAttribute('data-tempo-queue-settling', '');
    entry.removeAttribute('data-tempo-queue-dragged');
    entry.setAttribute('data-tempo-queue-settling', '');
    setTilt(entry, 0);
    setDragX(entry, 0);
    clearAllWaves(rows);
    if (dropSlot) dropSlot.removeAttribute('data-visible');

    if (canCommit) {
      const finalShift = getSlotTop(rows, source, target) - rows[source].top;
      shift(entry, finalShift);
    } else {
      for (const row of rows) shift(row.entry, 0);
    }

    const timer = setTimeout(() => {
      if (!settle || settle.timer !== timer) return;
      settle = undefined;
      finalize(canCommit);
    }, 215);
    settle = { timer, finalize };
  }

  list.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0 || gesture) return;
      flushSettle(true);
      clearTimeout(suppressTimer);
      suppressClick = false;
      const target = event.target as Element;
      const row = target.closest<QueueEntry>('ytmusic-player-queue-item');
      const entry =
        row?.closest<QueueEntry>(
          'ytmusic-playlist-panel-video-wrapper-renderer',
        ) ?? row;
      if (
        !row ||
        !entry ||
        entry.parentElement !== list ||
        !reorderable(entry) ||
        !queue.queue?.getItems
      )
        return;
      const handle = target.closest('.ytmusic-reorder-handle');
      const isLeftItems = Boolean(target.closest('.left-items'));
      const isLink = Boolean(target.closest('a'));
      if (!handle) {
        if (event.pointerType !== 'mouse') return;
        const blockedControl = target.closest(nonDragControlSelector);
        if (blockedControl && blockedControl !== row && row.contains(blockedControl)) return;
      }
      // On thumbnail/play button or links, allow normal clicks (< threshold) while still
      // enabling our animated drag once the pointer moves past the drag threshold.
      if (!isLeftItems && !isLink) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      gesture = {
        entry,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        isHandle: Boolean(handle),
      };
    },
    { capture: true, signal },
  );

  window.addEventListener(
    'pointermove',
    (event) => {
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      gesture.x = event.clientX;
      gesture.y = event.clientY;
      const threshold = gesture.isHandle ? 4 : 7;
      if (
        !drag &&
        Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) >=
          threshold
      )
        begin();
      if (drag) requestPreview();
    },
    { capture: true, signal },
  );

  window.addEventListener(
    'pointerup',
    (event) => {
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (drag && frame) {
        cancelAnimationFrame(frame);
        updatePreview();
      }
      const bounds = drag?.scroller.getBoundingClientRect();
      finish(
        !!bounds &&
          event.clientX >= bounds.left &&
          event.clientX <= bounds.right &&
          event.clientY >= bounds.top &&
          event.clientY <= bounds.bottom,
      );
    },
    { capture: true, signal },
  );

  for (const event of ['pointercancel', 'lostpointercapture', 'blur']) {
    window.addEventListener(event, () => finish(false), { signal });
  }
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && drag) {
        event.stopImmediatePropagation();
        finish(false);
      }
    },
    { capture: true, signal },
  );
  list.addEventListener(
    'dragstart',
    (event) => {
      if (!gesture) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    { capture: true, signal },
  );
  for (const type of ['click', 'tap']) {
    list.addEventListener(
      type,
      (event) => {
        if (event instanceof MouseEvent && event.detail === 0) return;
        if (!drag && !settle && !suppressClick) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      { capture: true, signal },
    );
  }

  // Let clicking anywhere on a queue row body (outside action buttons/handles) play that song.
  list.addEventListener(
    'click',
    (event) => {
      if (event.defaultPrevented || drag || settle || suppressClick) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as Element | null;
      if (!target || target.closest('.left-items, .ytmusic-reorder-handle')) return;

      const wrapper = target.closest<QueueEntry>('ytmusic-playlist-panel-video-wrapper-renderer');
      const row =
        target.closest<QueueEntry>('ytmusic-player-queue-item') ??
        wrapper?.querySelector<QueueEntry>('ytmusic-player-queue-item');
      if (!row || (wrapper ?? row).parentElement !== list) return;

      const control = target.closest(clickControlSelector);
      if (control && control !== row && row.contains(control)) return;

      if (!row.hasAttribute('selected') || row.getAttribute('play-button-state') === 'paused') {
        row.querySelector<HTMLElement>('ytmusic-play-button-renderer')?.click();
      }
    },
    { signal },
  );

  const observer = new MutationObserver(() => {
    flushSettle(false);
    finish(false, true);
    refresh();
  });
  observer.observe(list, { childList: true });
  refresh();
  return () => {
    clearTimeout(suppressTimer);
    clearTimeout(tiltTimer);
    clearLanded();
    flushSettle(false);
    finish(false, true);
    removeDropSlot();
    events.abort();
    observer.disconnect();
  };
}

export function mountTempoQueueReorder() {
  let attached: HTMLElement | null = null;
  let dispose = () => {};
  let discoveryObserver: MutationObserver | null = null;

  function ensureDiscoveryObserver() {
    if (attached?.isConnected) {
      discoveryObserver?.disconnect();
      return;
    }
    if (!discoveryObserver) {
      discoveryObserver = new MutationObserver(scheduleConnect);
    }
    const target =
      document.querySelector('ytmusic-player-page') ?? document.body;
    if (target) {
      discoveryObserver.disconnect();
      discoveryObserver.observe(target, { childList: true, subtree: true });
    }
  }

  function connect() {
    if (attached?.isConnected) {
      discoveryObserver?.disconnect();
      return;
    }
    const queue = document.querySelector<QueueElement>(queueSelector);
    const list =
      queue?.querySelector<HTMLElement>(':scope > #contents') ?? null;
    if (list === attached) return;
    dispose();
    attached = list;
    if (queue && list) {
      dispose = attachReorder(queue, list);
      discoveryObserver?.disconnect();
    } else {
      ensureDiscoveryObserver();
    }
  }
  let connectFrame: number | null = null;
  const scheduleConnect = () => {
    if (attached?.isConnected || connectFrame !== null || document.hidden) return;
    connectFrame = requestAnimationFrame(() => {
      connectFrame = null;
      connect();
    });
  };

  connect();
  ensureDiscoveryObserver();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      ensureDiscoveryObserver();
      scheduleConnect();
    }
  });
}

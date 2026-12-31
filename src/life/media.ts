/**
 * WHAT A TERRITORY SHOWS: a picture, a card of text, or a moving picture.
 *
 * Everything is drawn through one square canvas per item and uploaded as one layer of a
 * texture array, so the renderer never needs to know which kind it is painting. The true
 * aspect ratio travels beside the pixels and is undone in the shader.
 *
 * Triton formats are decoded by functions the host passes in (`TritonDecoders`): the codec
 * is a wasm worker the host already ships, not something this package should bundle.
 */

export const LAYER_SIZE = 512;

/** A URL, the bytes, or a function that fetches them (for a host with its own reader). */
export type MediaSource = string | Blob | (() => Promise<Blob>);

export type HexMedia =
  | { readonly kind: 'text' }
  | { readonly kind: 'image'; readonly source: MediaSource }
  | { readonly kind: 'video'; readonly source: MediaSource };

export interface HexItem {
  readonly id: string;
  readonly title: string;
  /** Longer text, for a text card and the host's detail view. */
  readonly body?: string;
  /** Items of one group are placed side by side and share an accent colour. */
  readonly group?: number;
  /** Optional per-item colour, used instead of the group's accent. */
  readonly color?: string;
  /** Optional card colours for hosts that match their own interface. */
  readonly cardColors?: {
    readonly top: string;
    readonly bottom: string;
    readonly title: string;
    readonly body: string;
    readonly fade: string;
  };
  /** Resting attention, any positive scale. */
  readonly salience?: number;
  readonly media: HexMedia;
}

/** A video whose frames are pulled one at a time. */
export interface FrameStream {
  readonly width: number;
  readonly height: number;
  next(): Promise<{ readonly bitmap: ImageBitmap; readonly durationMs: number }>;
  close(): void;
}

export interface TritonDecoders {
  /** Full-resolution pixels of a `.ti` (a PNG with a `trPP` rung). */
  image(bytes: Uint8Array): Promise<ImageBitmap>;
  /** A `tiBC` broadcast stream. */
  video(bytes: Uint8Array): Promise<FrameStream>;
}

export type MediaArm = 'text' | 'image' | 'ti-image' | 'animation' | 'video' | 'ti-video';

export interface LoadedMedia {
  readonly arm: MediaArm;
  readonly aspect: number;
  /** Draw the current picture. Returns false when there is nothing new to show. */
  draw(context: CanvasRenderingContext2D): boolean;
  /** Moving pictures only: start or stop spending decode time. */
  play(on: boolean): void;
  readonly moving: boolean;
  /** Why a moving picture stopped, when it did. */
  readonly stopped?: () => string | null;
  close(): void;
}

const ASPECT_LIMIT = 2.4;

/** Accent per group: evenly spread hues, the same in the shader, the legend and the cards. */
export function accent(group: number): [number, number, number] {
  const hue = (group * 0.618034 + 0.55) % 1;
  const channel = (offset: number): number => {
    const k = (offset + hue * 12) % 12;
    return 0.63 - 0.2 * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

export function accentCss(group: number, shade = 1): string {
  return 'rgb(' + accent(group).map((value) => String(Math.round(value * shade * 255))).join(' ') + ')';
}

/** Break text into at most `limit` lines that fit, marking a cut with an ellipsis. */
export function wrapText(
  measure: (text: string) => number,
  text: string,
  width: number,
  limit: number
): string[] {
  const lines: string[] = [];
  let line = '';
  const words = text.split(/\s+/).filter((word) => word !== '');
  const fit = (value: string): string => {
    let cut = value;
    while (cut.length > 1 && measure(cut + '…') > width) cut = cut.slice(0, -1);
    return cut + '…';
  };
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    const next = line === '' ? word : line + ' ' + word;
    if (measure(next) <= width) {
      line = next;
      continue;
    }
    if (lines.length === limit - 1) {
      lines.push(fit(next));
      return lines;
    }
    if (line !== '') lines.push(line);
    line = measure(word) <= width ? word : fit(word);
  }
  if (line !== '') lines.push(line);
  return lines;
}

/**
 * What the board is made of where nothing has been put on it: `film`, colourless under a soap
 * film's interference colours; `blue`, tinted glass; `plain`, colourless.
 */
export type ChamberFinish = 'film' | 'blue' | 'plain';

/** Typeset an item as a card. Text stays inside the circle a round territory can show. */
export function drawCard(context: CanvasRenderingContext2D, item: HexItem, finish: ChamberFinish = 'film'): void {
  const size = LAYER_SIZE;
  const group = item.group ?? 0;
  const custom = item.cardColors;
  const ground = context.createLinearGradient(0, 0, size, size);
  ground.addColorStop(0, custom ? custom.top : finish === 'blue' ? '#1b2740' : '#1c1c1f');
  ground.addColorStop(1, custom ? custom.bottom : finish === 'blue' ? '#0f1728' : '#101012');
  context.fillStyle = ground;
  context.fillRect(0, 0, size, size);
  // The group's colour as a light falling on the card, not as its ground.
  const glow = context.createRadialGradient(size / 2, 0, 0, size / 2, 0, size * 0.9);
  glow.addColorStop(0, item.color ?? accentCss(group));
  glow.addColorStop(1, 'transparent');
  context.globalAlpha = custom ? 0.13 : finish === 'blue' ? 0.28 : 0;
  context.fillStyle = glow;
  context.fillRect(0, 0, size, size);
  context.globalAlpha = 1;
  context.textAlign = 'center';
  context.textBaseline = 'middle';

  const body = item.body !== undefined && item.body.trim() !== item.title.trim() ? item.body.trim() : '';
  const measure = (text: string): number => context.measureText(text).width;
  const titleFont = (px: number): string => '650 ' + String(px) + 'px ui-sans-serif, system-ui, sans-serif';
  // The largest size whose longest word fits whole and whose lines fit the height.
  const titleLimit = body === '' ? 4 : 2;
  const titleWidth = size * (body === '' ? 0.74 : 0.66);
  let px = body === '' ? 92 : 54;
  let title: string[] = [];
  for (; px >= 26; px -= 4) {
    context.font = titleFont(px);
    title = wrapText(measure, item.title, titleWidth, titleLimit);
    if (!title.some((line) => line.endsWith('…'))) break;
  }
  const bodyPx = 27;
  context.font = '450 ' + String(bodyPx) + 'px ui-sans-serif, system-ui, sans-serif';
  const bodyLines = body === '' ? [] : wrapText(measure, body, size * 0.74, 6);
  const titleLine = px * 1.08;
  const bodyLine = bodyPx * 1.36;
  const gap = bodyLines.length > 0 ? 18 : 0;
  let y = size / 2 - (title.length * titleLine + gap + bodyLines.length * bodyLine) / 2;
  context.font = titleFont(px);
  context.fillStyle = custom ? custom.title : '#f6f8fc';
  for (const line of title) {
    context.fillText(line, size / 2, y + titleLine / 2);
    y += titleLine;
  }
  y += gap;
  context.font = '450 ' + String(bodyPx) + 'px ui-sans-serif, system-ui, sans-serif';
  context.fillStyle = custom ? custom.body : 'rgb(232 238 248 / 0.86)';
  for (const line of bodyLines) {
    context.fillText(line, size / 2, y + bodyLine / 2);
    y += bodyLine;
  }
}

/** Stretch to the square layer, cropping only what is too long and thin to show. */
function drawPicture(context: CanvasRenderingContext2D, picture: CanvasImageSource, width: number, height: number): void {
  const keepWidth = Math.min(width, height * ASPECT_LIMIT);
  const keepHeight = Math.min(height, width * ASPECT_LIMIT);
  context.imageSmoothingQuality = 'high';
  context.clearRect(0, 0, LAYER_SIZE, LAYER_SIZE);
  context.drawImage(
    picture,
    (width - keepWidth) / 2,
    (height - keepHeight) / 2,
    keepWidth,
    keepHeight,
    0,
    0,
    LAYER_SIZE,
    LAYER_SIZE
  );
}

function clampAspect(width: number, height: number): number {
  return Math.max(1 / ASPECT_LIMIT, Math.min(ASPECT_LIMIT, width / height));
}

async function readBytes(source: MediaSource): Promise<Blob> {
  if (typeof source === 'function') return source();
  if (typeof source !== 'string') return source;
  const response = await fetch(source, { credentials: 'omit' });
  if (!response.ok) throw new Error('HTTP ' + String(response.status));
  return response.blob();
}

/** True when a PNG carries a full-resolution triton rung. */
export function hasTritonRung(bytes: Uint8Array): boolean {
  if (bytes.length < 20 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 12 <= bytes.length; ) {
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    if (type === 'trPP') return true;
    if (type === 'IEND') return false;
    at += 12 + view.getUint32(at, false);
  }
  return false;
}

/** The type of an image format that can hold an animation, from its signature. */
function animatedType(bytes: Uint8Array): string | null {
  const ascii = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(0, 4) === 'GIF8') return 'image/gif';
  if (ascii(1, 4) === 'PNG') return 'image/png';
  return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP' ? 'image/webp' : null;
}

function isTritonStream(bytes: Uint8Array): boolean {
  return bytes.length > 4 && String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!) === 'tiBC';
}

function still(arm: MediaArm, bitmap: ImageBitmap): LoadedMedia {
  return {
    arm,
    aspect: clampAspect(bitmap.width, bitmap.height),
    moving: false,
    draw: (context) => {
      drawPicture(context, bitmap, bitmap.width, bitmap.height);
      return true;
    },
    play: () => undefined,
    close: () => bitmap.close(),
  };
}

/** SVG has no intrinsic bitmap for `createImageBitmap`, so it goes through an element. */
async function decodeNative(blob: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(blob);
  } catch {
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth || LAYER_SIZE;
      canvas.height = image.naturalHeight || LAYER_SIZE;
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      return await createImageBitmap(canvas);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** GIF, APNG or animated WebP as a frame stream; null when it is still or cannot be read so. */
async function openAnimation(bytes: Uint8Array, type: string): Promise<FrameStream | null> {
  if (typeof ImageDecoder === 'undefined' || !(await ImageDecoder.isTypeSupported(type))) return null;
  const decoder = new ImageDecoder({ data: new Uint8Array(bytes), type });
  try {
    await Promise.all([decoder.completed, decoder.tracks.ready]);
    const track = decoder.tracks.selectedTrack;
    if (track === null || track.frameCount < 2) {
      decoder.close();
      return null;
    }
    const first = await decoder.decode({ frameIndex: 0 });
    const { displayWidth: width, displayHeight: height } = first.image;
    first.image.close();
    let index = 0;
    return {
      width,
      height,
      next: async () => {
        const { image } = await decoder.decode({ frameIndex: index });
        index = (index + 1) % track.frameCount;
        const durationMs = (image.duration ?? 100_000) / 1000;
        const bitmap = await createImageBitmap(image);
        image.close();
        // Browsers play a GIF that asks for no delay at 10 frames a second.
        return { bitmap, durationMs: durationMs < 20 ? 100 : durationMs };
      },
      close: () => decoder.close(),
    };
  } catch {
    decoder.close();
    return null;
  }
}

function playStream(arm: 'ti-video' | 'animation', stream: FrameStream): LoadedMedia {
  let playing = false;
  let closed = false;
  let pulling = false;
  let due = 0;
  let ready: { readonly bitmap: ImageBitmap; readonly durationMs: number } | null = null;
  let stopped: string | null = null;
  const pull = (): void => {
    if (pulling || closed || ready !== null || stopped !== null) return;
    pulling = true;
    stream.next().then(
      (frame) => {
        pulling = false;
        if (closed) frame.bitmap.close();
        else ready = frame;
      },
      // A frame that will not decode ends the motion; the last good picture stays up.
      (error: unknown) => {
        pulling = false;
        stopped = error instanceof Error ? error.message : String(error);
      }
    );
  };
  pull();
  return {
    arm,
    aspect: clampAspect(stream.width, stream.height),
    moving: true,
    stopped: () => stopped,
    draw: (context) => {
      const now = performance.now();
      if (ready === null || now < due) return false;
      due = Math.max(due, now - ready.durationMs) + ready.durationMs;
      drawPicture(context, ready.bitmap, stream.width, stream.height);
      ready.bitmap.close();
      ready = null;
      if (playing) pull();
      return true;
    },
    play: (on) => {
      playing = on;
      if (on) pull();
    },
    close: () => {
      closed = true;
      ready?.bitmap.close();
      stream.close();
    },
  };
}

async function playElement(blob: Blob): Promise<LoadedMedia> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadeddata', () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error(video.error?.message || 'this browser cannot play it')), {
        once: true,
      });
      video.src = url;
      video.load();
    });
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
  // One upload per decoded frame, where the browser says when that is.
  let fresh = true;
  let shown = -1;
  const perFrame = typeof video.requestVideoFrameCallback === 'function';
  const onFrame = (): void => {
    fresh = true;
    video.requestVideoFrameCallback(onFrame);
  };
  if (perFrame) video.requestVideoFrameCallback(onFrame);
  return {
    arm: 'video',
    aspect: clampAspect(video.videoWidth, video.videoHeight),
    moving: true,
    draw: (context) => {
      if (video.readyState < 2 || (perFrame ? !fresh : video.currentTime === shown)) return false;
      fresh = false;
      shown = video.currentTime;
      drawPicture(context, video, video.videoWidth, video.videoHeight);
      return true;
    },
    play: (on) => {
      if (on && video.paused) void video.play().catch(() => undefined);
      else if (!on && !video.paused) video.pause();
    },
    close: () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    },
  };
}

/** Load an item's media. The format is read from the bytes, not from the URL. */
export async function loadMedia(item: HexItem, triton?: TritonDecoders, finish: () => ChamberFinish = () => 'film'): Promise<LoadedMedia> {
  if (item.media.kind === 'text') {
    return {
      arm: 'text',
      aspect: 1,
      moving: false,
      draw: (context) => {
        drawCard(context, item, finish());
        return true;
      },
      play: () => undefined,
      close: () => undefined,
    };
  }
  const blob = await readBytes(item.media.source);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (isTritonStream(bytes)) {
    if (triton === undefined) throw new Error('no triton decoder');
    return playStream('ti-video', await triton.video(bytes));
  }
  if (item.media.kind === 'video') return playElement(blob);
  if (triton !== undefined && hasTritonRung(bytes)) {
    try {
      return still('ti-image', await triton.image(bytes));
    } catch {
      // A `.ti` is a valid PNG: its floor still paints when the rung will not decode.
    }
  }
  const type = animatedType(bytes);
  const animation = type === null ? null : await openAnimation(bytes, type);
  return animation === null ? still('image', await decodeNative(blob)) : playStream('animation', animation);
}

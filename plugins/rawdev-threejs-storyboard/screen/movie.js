// 컷을 MP4 로 만든다(docs/ko/history/draft_plugin_3d.md 5.6절 6번): 1280x720, 초당 30장, H.264, 소리 없음. 화면과 다른 캔버스에 그리므로 만드는 동안에도 화면을 쓸 수 있다.
// 고른 표시와 관절 표시는 넣지 않는다.
import { TD } from '../src/draw.js';
import { mp4Muxer } from '../src/mp4.js';
import { Stage } from './stage.js';
import { movieFrames, SHOT_FPS } from './time.js';

export const MOVIE = { width: 1280, height: 720, fps: SHOT_FPS };
const BITRATE = 6_000_000;
/** 이만큼마다 혼자 그려지는 장면(key frame)을 넣는다. 컷의 첫 장면에도 넣는다. */
const KEY_EVERY = MOVIE.fps * 2;

/** 이 브라우저가 만들 수 있는 H.264 설정. 없으면 null. */
export async function movieConfig() {
  if (typeof VideoEncoder !== 'function' || typeof VideoFrame !== 'function') return null;
  for (const profile of ['6400', '4d40', '42e0']) {
    const c = { codec: `avc1.${profile}1f`, width: MOVIE.width, height: MOVIE.height, bitrate: BITRATE, framerate: MOVIE.fps, latencyMode: 'quality', avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) return c; } catch { /* 이 설정을 모르는 브라우저다. 다음 것을 본다 */ }
  }
  return null;
}

/** 화면이 그려질 틈을 준다. setTimeout 은 가려진 탭에서 1초로 늘어나므로 쓰지 않는다. */
const rest = () => new Promise((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); resolve(); }; c.port2.postMessage(0); });

/** 컷들(shots)로 mp4 Blob 을 만든다. report(만든 장면, 전체)가 false 를 돌려주면 그만두고 null 이다. */
export async function makeMovie({ ix, shots, config, maxBytes, report, clipDuration }) {
  const frames = movieFrames(shots);
  if (clipDuration !== undefined && shots.length === 1) {
    const count = Math.round(clipDuration * MOVIE.fps);
    if (frames.length > count) frames.length = count;
    const hold = { shot: shots[0].id, t: shots[0].length, first: false };
    while (frames.length < count) frames.push(hold);
  }
  const canvas = document.createElement('canvas');
  canvas.width = MOVIE.width;
  canvas.height = MOVIE.height;
  const stage = new Stage(canvas);
  let failed = null;
  const mux = mp4Muxer({ video: MOVIE, audio: null });
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        if (meta?.decoderConfig) mux.setVideoConfig(meta.decoderConfig.description, meta.decoderConfig.colorSpace);
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        mux.addVideo(bytes, chunk.type === 'key', Math.round(chunk.timestamp * MOVIE.fps / 1e6));
      } catch (err) { failed ??= err; }
    },
    error: (err) => { failed ??= err; },
  });
  try {
    encoder.configure(config);
    stage.resize(MOVIE.width, MOVIE.height, 1);
    stage.setData(ix);
    const frame = { x: 0, y: 0, w: MOVIE.width, h: MOVIE.height };
    let since = performance.now();
    for (let k = 0; k < frames.length; k += 1) {
      if (failed) throw failed;
      // 그래픽을 잃으면 그린 것 없이 검은 장면이 들어가므로 멈춘다
      if (stage.renderer.getContext().isContextLost()) throw new Error('The graphics card stopped for a moment. Try again');
      if (k === 0 || frames[k] !== frames[k - 1]) {
        const world = TD.worldAt(ix, { shot: frames[k].shot, t: frames[k].t });
        stage.setWorld(world);
        stage.render(world.camera, frame, false);
      }
      const vf = new VideoFrame(canvas, { timestamp: Math.round(k * 1e6 / MOVIE.fps), duration: Math.round(1e6 / MOVIE.fps) });
      encoder.encode(vf, { keyFrame: frames[k].first || k % KEY_EVERY === 0 });
      vf.close();
      if (mux.bytes > maxBytes) throw new Error(`The video is larger than the ${Math.round(maxBytes / 1048576)} MB limit of this work. Export one cut at a time`);
      while (encoder.encodeQueueSize > 4 && !failed) await rest();
      if (performance.now() - since > 12) { if (report(k + 1, frames.length) === false) return null; await rest(); since = performance.now(); }
    }
    await encoder.flush();
    if (failed) throw failed;
    if (report(frames.length, frames.length) === false) return null;
    return { blob: mux.finish(), frames: frames.length };
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    stage.dispose();
  }
}

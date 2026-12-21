import { effectiveRatio, resolveFrameFile } from '../src/timeline.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';

export function makePreview(media, t) {
  const container = $('preview');
  const a = $('still-a'), b = $('still-b'), video = $('preview-video');
  let sample = null, moving = false, wantedVideo = null, loadedVideo = null, failedVideo = null;
  let read = null;

  function showImage(img, file) {
    if (img.dataset.wanted === (file ?? '')) return;
    img.dataset.wanted = file ?? '';
    delete img.dataset.failed;
    img.hidden = true;
    if (!file) { img.removeAttribute('src'); return; }
    void media.image(file, true).then((url) => {
      if (img.dataset.wanted !== file) return;
      img.src = url;
      img.hidden = false;
    }).catch(() => {
      if (img.dataset.wanted === file) { img.dataset.failed = 'true'; refresh(); }
    });
  }

  function playback() {
    const visible = Boolean(wantedVideo && loadedVideo === wantedVideo && video.readyState >= 2 && failedVideo !== wantedVideo);
    if (visible && sample?.videoTime != null) {
      const target = Math.max(0, Math.min(sample.videoTime, Number.isFinite(video.duration) ? Math.max(0, video.duration - .001) : sample.videoTime));
      const threshold = moving ? .24 : .014;
      if (!video.seeking && Math.abs(video.currentTime - target) > threshold) video.currentTime = target;
      video.muted = $('mute').checked;
      if (moving && video.paused && !video.seeking) void video.play().catch(() => {});
    }
    if ((!visible || !moving) && !video.paused) video.pause();
    video.hidden = !visible;
    return visible;
  }

  function chooseVideo(file) {
    if (file === wantedVideo) return;
    wantedVideo = file;
    failedVideo = null;
    if (loadedVideo !== file) {
      video.pause();
      video.removeAttribute('src');
      loadedVideo = null;
    }
    read = null;
    if (!file) return;
    read = media.video(file);
    const pending = read;
    void pending.then((url) => {
      if (read !== pending || wantedVideo !== file) return;
      loadedVideo = file;
      video.src = url;
    }).catch(() => {
      if (read !== pending || wantedVideo !== file) return;
      failedVideo = file;
      if (sample) draw(sample.model, sample, moving);
    });
  }

  const refresh = () => { if (sample) draw(sample.model, sample, moving); };
  video.addEventListener('loadeddata', refresh);
  video.addEventListener('seeked', refresh);
  video.addEventListener('error', () => { if (loadedVideo) { failedVideo = loadedVideo; refresh(); } });
  $('mute').addEventListener('change', playback);
  $('show-notes').addEventListener('change', refresh);
  let lastNotes = '';
  function displayNotes(notes) {
    const key = JSON.stringify(notes);
    if (key === lastNotes) return;
    lastNotes = key;
    const text = notes.map((note) => note.text).filter(Boolean).join('\n');
    $('note-overlay').textContent = text;
    $('note-overlay').hidden = !text;
    $('arrows').replaceChildren();
    for (const { arrow } of notes) {
      if (!arrow) continue;
      const [x1, y1] = arrow.from.map((v) => v * 100), [x2, y2] = arrow.to.map((v) => v * 100);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('d', `M${x1} ${y1}L${x2} ${y2}m${-2 * Math.cos(angle - .55)} ${-2 * Math.sin(angle - .55)}L${x2} ${y2}l${-2 * Math.cos(angle + .55)} ${-2 * Math.sin(angle + .55)}`);
      p.setAttribute('stroke', '#ffbf8c');
      p.setAttribute('stroke-width', '2.5');
      p.setAttribute('fill', 'none');
      p.setAttribute('vector-effect', 'non-scaling-stroke');
      $('arrows').append(p);
    }
  }

  function draw(model, current, play) {
    sample = current && { ...current, model };
    moving = play;
    if (!current) {
      delete container.dataset.shot;
      delete container.dataset.file;
      delete container.dataset.take;
      chooseVideo(null);
      showImage(a, null);
      showImage(b, null);
      playback();
      displayNotes([]);
      $('preview-empty').textContent = t('Select a shot to review.', '검토할 샷을 선택하세요.');
      $('preview-empty').hidden = false;
      $('preview-mode').textContent = '';
      return;
    }
    const ratio = effectiveRatio(model.project, current.scene, current.shot).split(':').map(Number);
    container.style.setProperty('--aspect', `${ratio[0]} / ${ratio[1]}`);
    $('preview').style.maxWidth = `${57 * ratio[0] / ratio[1]}vh`;
    const first = current.frame ? resolveFrameFile(model, current.frame) : null;
    const next = current.nextFrame && current.mix > 0 ? resolveFrameFile(model, current.nextFrame) : null;
    const videoFile = current.videoTime == null ? null : current.take?.file ?? null;
    chooseVideo(videoFile);
    const hasVideo = playback();
    showImage(a, first);
    showImage(b, next);
    const { x, y, zoom } = current.framing;
    for (const img of [a, b]) img.style.transform = `translate(${x * (zoom - 1) * 50}%, ${y * (zoom - 1) * 50}%) scale(${zoom})`;
    a.style.opacity = '1';
    b.style.opacity = next ? String(current.mix) : '0';
    a.style.visibility = b.style.visibility = hasVideo ? 'hidden' : '';
    const stillUnavailable = first && a.dataset.wanted === first && a.dataset.failed;
    $('preview-empty').textContent = videoFile && failedVideo === videoFile
      ? t('This video cannot be played in this browser.', '이 브라우저에서 영상을 재생할 수 없습니다.')
      : videoFile ? t('Reading video…', '영상을 읽는 중…')
        : stillUnavailable ? t('This frame image could not be read.', '이 프레임의 이미지 파일을 읽을 수 없습니다.') : t('Add a frame image to this shot.', '이 샷에 프레임 이미지를 추가하세요.');
    $('preview-empty').hidden = hasVideo || Boolean(first && !stillUnavailable);
    $('preview-mode').textContent = hasVideo ? t('Video', '영상') : t('Animatic', '애니매틱');
    container.dataset.shot = current.shot.id;
    container.dataset.file = hasVideo ? videoFile : first ?? '';
    container.dataset.take = hasVideo ? current.take.id : '';
    displayNotes($('show-notes').checked ? current.notes : []);
  }
  function retryUnavailable() {
    for (const img of [a, b]) if (img.dataset.failed) delete img.dataset.wanted;
    if (failedVideo) { wantedVideo = null; failedVideo = null; }
  }
  return { draw, retryUnavailable };
}

// ---- 화면의 언어 ----
// 화면 글은 영어가 원문이다. 호스트가 capabilities 의 language 로 'ko' 를 주면 아래 KO 사전의 한국어를 보인다(plugin-guide 4.4절).
// 언어는 처음 그리기 전에 한 번 정하고(setLang), 사람이 언어를 바꾸면 호스트가 화면을 다시 연다. AI 에게 보내는 것과 논리나 호스트가 준 글
// (summary, 오류), 사진의 붙인 말은 바꾸지 않는다. 화면은 다른 파일을 읽지 못해 사전을 여기 둔다.
// t() 의 첫 인자는 늘 글자 그대로의 문자열이다. src/screen.test.ts 가 쓰인 열쇠와 사전이 맞는지 본다.
let lang = 'en';
const KO = {
  'Camera tools': '카메라 도구',
  'Camera': '카메라',
  'How to use this screen': '이 화면 쓰는 법',
  'Help': '도움말',
  'Photos': '사진',
  'Photo {n}': '사진 {n}',
  '1 photo': '사진 1장',
  '{n} photos': '사진 {n}장',
  'Take photo': '사진 찍기',
  'Adding the photo': '사진을 넣는 중',
  'No photos yet. Press Take photo. On a phone it opens the camera.': '아직 사진이 없습니다. 사진 찍기를 누르세요. 휴대폰에서는 카메라가 열립니다.',
  'No photos yet.': '아직 사진이 없습니다.',
  'This AIC cannot add files to a work. Update AIC to take photos.': '이 AIC 는 작업에 파일을 넣지 못합니다. 사진을 찍으려면 AIC 를 새 버전으로 올리세요.',
  'Photos are taken on the main screen of this work.': '사진은 이 작업의 주 화면에서 찍습니다.',
  'The photo was not added': '사진을 넣지 못했습니다',
  'That file is not a picture. Choose a photo.': '그 파일은 그림이 아닙니다. 사진을 고르세요.',
  'That photo is already here.': '그 사진은 이미 있습니다.',
  'Delete this photo': '이 사진 지우기',
  'Delete photo {n}': '사진 {n} 지우기',
  'Delete this photo?': '이 사진을 지울까요?',
  'Delete': '지우기',
  'Cancel': '취소',
  'Select all photos': '사진 모두 고르기',
  'Clear the selection': '고른 것 풀기',
  'Clear the selection (Esc)': '고른 것 풀기 (Esc)',
  '1 photo selected': '사진 1장 고름',
  '{n} photos selected': '사진 {n}장 고름',
  'Send the selected photos to the AI': '고른 사진을 AI 에게 보내기',
  'What should the AI do with them?': 'AI 가 이 사진으로 무엇을 할까요?',
  'Your words to the AI': 'AI 에게 할 말',
  'Send': '보내기',
  'Could not send the photos': '사진을 보내지 못했습니다',
  'Sent to the AI ({id})': 'AI 에게 보냈습니다 ({id})',
  'The change was not saved': '바뀐 것을 저장하지 못했습니다',
  'Take photos and give them to the AI': '사진을 찍어 AI 에게 건네기',
  'Press Take photo. On a phone it opens the camera. To pick photos you already have, press the picture button next to it. Take as many as you like, one after another.': '사진 찍기를 누르세요. 휴대폰에서는 카메라가 열립니다. 이미 있는 사진을 고르려면 옆의 그림 버튼을 누르세요. 여러 장을 잇달아 찍어도 됩니다.',
  'Choose from photos': '사진첩에서 고르기',
  'A new photo is selected for you. Tap photos to select or unselect them.': '새로 찍은 사진은 바로 골라 둡니다. 사진을 누르면 고르거나 풉니다.',
  'Write what the AI should do in the box at the top and press Send. You can also send without words.': '위의 칸에 AI 가 할 일을 적고 보내기를 누르세요. 말 없이 보내도 됩니다.',
  'The trash button deletes a photo from this screen. You are asked first.': '휴지통 버튼은 이 화면에서 사진을 지웁니다. 지우기 전에 한 번 묻습니다.',
  'The AI can read the photos, write captions, put them in order and use them in other screens, for example as a picture in a note.': 'AI 는 사진을 읽고, 설명을 붙이고, 차례를 바꾸고, 다른 화면에 넣어 쓸 수 있습니다. 예를 들어 노트의 그림으로 넣습니다.',
  'A photo larger than 10 MB is kept outside the change history, and AIC asks you before it is added.': '10MB 보다 큰 사진은 변경 기록 밖에 보관하며, 넣기 전에 AIC 가 먼저 묻습니다.',
};

/** 화면 글. 영어 원문을 열쇠로 한국어 사전에서 찾고, {이름} 을 vars 로 채운다. 사전에 없는 글은 원문을 쓰고 한 번만 알린다. */
const warned = new Set();
function t(text, vars) {
  let out = text;
  if (lang === 'ko') {
    if (Object.prototype.hasOwnProperty.call(KO, text)) out = KO[text];
    else if (!warned.has(text)) {
      warned.add(text);
      console.warn(`No Korean text for: ${text}`);
    }
  }
  return vars ? out.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m)) : out;
}
// ---- 화면의 언어 끝 ----

/** 화면의 언어를 정한다. 'ko' 가 아니면 영어다. */
function setLang(value) {
  lang = value === 'ko' ? 'ko' : 'en';
}

export { KO, t, setLang };

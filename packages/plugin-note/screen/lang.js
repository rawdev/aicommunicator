// ---- 화면의 언어 ----
// 화면 글은 영어가 원문이다. 호스트가 capabilities 의 language 로 'ko' 를 주면 아래 KO 사전의 한국어를 보인다(plugin-guide 4.4절).
// 언어는 처음 그리기 전에 한 번 정하고(setLang), 사람이 언어를 바꾸면 호스트가 화면을 다시 연다. AI 에게 보내는 것(선택 내용)과 논리나
// 호스트가 준 글(summary, 오류), 노트의 내용과 저장한 파일의 글은 바꾸지 않는다. 화면은 다른 파일을 읽지 못해 사전을 여기 둔다.
// t() 의 첫 인자는 늘 글자 그대로의 문자열이다. src/lang.test.ts 가 쓰인 열쇠와 사전이 맞는지 본다.
let lang = 'en';
const KO = {
  // 위의 줄
  'Note tools': '노트 도구',
  'Show corrections': '첨삭 보이기',
  'Hide corrections': '첨삭 숨기기',
  'Save as an HTML page or a PNG picture': 'HTML 페이지나 PNG 그림으로 저장',
  'Save': '저장',
  'How to use this screen': '이 화면 쓰는 법',
  'Help': '도움말',
  '1 block': '블록 1개',
  '{n} blocks': '블록 {n}개',
  '1 open correction': '열린 첨삭 1개',
  '{n} open corrections': '열린 첨삭 {n}개',
  'Corrections in the margin': '여백의 첨삭',
  'Show closed corrections': '닫은 첨삭 보이기',
  'Hide closed corrections': '닫은 첨삭 숨기기',
  'More': '더 보기',
  // 빈 노트
  'The note is empty.': '노트가 비었습니다.',
  'The note is empty. Ask the AI to write it: text, headings, math, tables, charts and pictures.': '노트가 비었습니다. AI 에게 써 달라고 하세요. 글, 제목, 수식, 표, 차트, 그림을 넣을 수 있습니다.',
  // 글꼴
  'Could not read the font of the note. Lines may break at other words.': '노트의 글꼴을 읽지 못했습니다. 줄이 다른 낱말에서 나뉠 수 있습니다.',
  // 첨삭
  'Replace': '바꾸기',
  'Insert': '넣기',
  'Delete': '지우기',
  'Comment': '의견',
  'Underline': '밑줄',
  'Drawing': '그림 표시',
  'Accepted': '받아들임',
  'Dismissed': '버림',
  'Row {row}, {column}': '{row}행, {column}',
  'Row {row}': '{row}행',
  'Chart value: row {row}, {column}': '차트 값: {row}행, {column}',
  'Lost its place: the note changed there.': '가리키던 곳을 찾지 못합니다. 그 부분의 노트가 바뀌었습니다.',
  'The note there has changed since, so its place is not marked.': '닫은 뒤에 그 부분의 노트가 바뀌어 위치를 표시하지 않습니다.',
  'Correction': '첨삭',
  'Closed correction': '닫은 첨삭',
  'Close': '닫기',
  'Accept this correction': '이 첨삭을 받아들입니다',
  'Dismiss this correction': '이 첨삭을 버립니다',
  'Accept': '받아들이기',
  'Dismiss': '버리기',
  'Accepted correction {n}': '첨삭 {n}을 받아들였습니다',
  'Dismissed correction {n}': '첨삭 {n}을 버렸습니다',
  // 고르기와 보내기
  'Tell the AI about what you selected': '고른 것을 AI 에게 알리기',
  'What should change here?': '여기서 무엇을 바꿀까요?',
  'Your words to the AI': 'AI 에게 하는 말',
  'Send': '보내기',
  'Clear the selection (Esc)': '고른 것 풀기 (Esc)',
  'Clear the selection': '고른 것 풀기',
  '{n} selected': '{n}개 고름',
  '{n} selected before': '앞서 {n}개 고름',
  'Use the words you selected': '고른 글자 쓰기',
  'Use this part': '이 부분 고르기',
  'Add': '더하기',
  'Add to what you selected before': '앞서 고른 것에 더하기',
  'Block': '블록',
  'Heading': '제목',
  'Paragraph': '문단',
  'Formula': '수식',
  'Table': '표',
  'Chart': '차트',
  'Picture': '그림',
  'Divider': '나눔 줄',
  'Text "{text}"': '글 "{text}"',
  'Formula part "{text}"': '수식 부분 "{text}"',
  'Cell: row {row}, {column}': '칸: {row}행, {column}',
  'Column {column}': '{column} 열',
  'Correction {n}': '첨삭 {n}',
  'Write what you want the AI to do': 'AI 가 할 일을 적으세요',
  'Sent to the AI ({id})': 'AI 에게 보냈습니다 ({id})',
  'Could not send the selection': '고른 것을 보내지 못했습니다',
  'LaTeX of the formula. Drag over part of it to select that part.': '수식의 LaTeX 원문입니다. 일부를 끌어 고르면 그 부분을 고릅니다.',
  '{n} places did not fit and were left out. The AI is told.': '{n}곳은 들어가지 않아 뺐습니다. AI 에게 알렸습니다.',
  // 저장
  'This version of AIC cannot save files made by a screen. Update AIC': '이 AIC 버전은 화면이 만든 파일을 저장하지 못합니다. AIC 를 업데이트하세요',
  'Files can be saved while this screen is open for your work': '이 화면이 작업 화면으로 열려 있을 때 저장할 수 있습니다',
  'Wait until the file being made is done': '만들고 있는 파일이 끝날 때까지 기다리세요',
  'HTML page (.html), opens on its own': 'HTML 페이지 (.html), 혼자 열립니다',
  'PNG picture (.png)': 'PNG 그림 (.png)',
  'Include corrections': '첨삭 넣기',
  'Include drawings': '그림 넣기',
  'The drawings of the layers shown on the screen': '화면에 보이는 층의 그림',
  'Saved before ({n})': '앞서 저장한 파일 ({n})',
  'Save {name} to the work folder again': '{name} 을 작업 폴더에 다시 저장',
  'Making the HTML page': 'HTML 페이지를 만드는 중',
  'Making the picture': '그림을 만드는 중',
  'Saving the file': '파일을 저장하는 중',
  'Could not add the file to the work': '파일을 작업에 넣지 못했습니다',
  'Could not save the file': '파일을 저장하지 못했습니다',
  'Saved {name} to the work folder: {path}': '{name} 을 작업 폴더에 저장했습니다: {path}',
  'Downloaded {name}': '{name} 을 내려받았습니다',
  'The note is too long for one picture. Save it as an HTML page.': '노트가 길어서 그림 하나에 담지 못합니다. HTML 페이지로 저장하세요.',
  'Could not make the picture': '그림을 만들지 못했습니다',
  'The change was not saved': '변경이 저장되지 않았습니다',
  'Link to {href}. Links do not open on this screen.': '{href} 로 가는 링크입니다. 이 화면에서는 링크를 열지 않습니다.',
  // 그림 층과 펜
  'Drawing layers': '그림 층',
  'Drawings by the AI ({n})': 'AI 의 그림 ({n})',
  'My drawings ({n})': '내 그림 ({n})',
  '1 drawing lost its block, because the block was removed. It is not shown.': '그림 1개는 붙어 있던 블록이 지워져서 보이지 않습니다.',
  '{n} drawings lost their block, because the block was removed. They are not shown.': '그림 {n}개는 붙어 있던 블록이 지워져서 보이지 않습니다.',
  'Delete my drawings that lost their block ({n})': '블록을 잃은 내 그림 지우기 ({n})',
  'Press again to delete all {n} of my drawings': '한 번 더 누르면 내 그림 {n}개를 모두 지웁니다',
  'Delete all my drawings': '내 그림 모두 지우기',
  'Your drawings are saved in the note. The AI reads them but does not change them.': '내 그림은 노트에 저장됩니다. AI 는 읽기만 하고 바꾸지 않습니다.',
  'My drawing {n}': '내 그림 {n}',
  'Drawing by the AI': 'AI 의 그림',
  'Delete my selected drawing': '고른 내 그림 지우기',
  'Delete my {n} selected drawings': '고른 내 그림 {n}개 지우기',
  'Deleted 1 drawing': '그림 1개를 지웠습니다',
  'Deleted {n} drawings': '그림 {n}개를 지웠습니다',
  'Pen': '펜',
  'Done': '완료',
  'Turn the pen off': '펜 끄기',
  'Pen: draw on the note. Each line you draw is saved in your layer': '펜: 노트 위에 그립니다. 그린 선은 하나씩 내 층에 저장됩니다',
  'Esc ends drawing. Each line is saved in your layer; Ctrl+Z takes it back.': 'Esc 로 그리기를 마칩니다. 선은 하나씩 내 층에 저장되고 Ctrl+Z 로 되돌립니다.',
  'Each line you draw is saved in your layer of the note. Select a line to send it to the AI or to delete it. The layers button hides or clears your layer.': '그린 선은 하나씩 노트의 내 층에 저장됩니다. 선을 고르면 AI 에게 보내거나 지울 수 있습니다. 층 버튼으로 내 층을 감추거나 비웁니다.',
  'Drawings can be saved while this screen is open for your work': '이 화면이 작업 화면으로 열려 있을 때 그림을 저장할 수 있습니다',
  'There is nothing on the note to draw on yet': '노트가 비어 있어 아직 그릴 수 없습니다',
  // 도움말
  'Read, select, then tell the AI': '읽고, 고르고, AI 에게 말하기',
  'The AI writes this note and corrects it. You do not edit it yourself: you accept or dismiss each correction, and you tell the AI what to change.': 'AI 가 이 노트를 쓰고 첨삭합니다. 직접 고치지는 않습니다. 첨삭마다 받아들이거나 버리고, 바꿀 것을 AI 에게 말합니다.',
  'Click a paragraph, heading, formula, table, chart or picture to select it.': '문단, 제목, 수식, 표, 차트, 그림을 누르면 고릅니다.',
  'Drag over a few words to select just those words.': '몇 낱말을 끌면 그 낱말만 고릅니다.',
  'Click a formula, then drag over part of its LaTeX shown under it to select that part.': '수식을 누른 뒤 아래에 보이는 LaTeX 원문의 일부를 끌면 그 부분을 고릅니다.',
  'Click a table cell; click it again for its row. Click a row number or a column name for the whole row or column.': '표의 칸을 누릅니다. 한 번 더 누르면 그 행을 고릅니다. 행 번호나 열 이름을 누르면 행이나 열 전체를 고릅니다.',
  'Click a bar, point or slice of a chart to select that value.': '차트의 막대, 점, 조각을 누르면 그 값을 고릅니다.',
  'Ctrl-click (Cmd-click on a Mac) adds or removes, and Shift-click selects the blocks in between.': 'Ctrl(맥은 Cmd)을 누른 채 누르면 더하거나 빼고, Shift 를 누른 채 누르면 사이의 블록을 고릅니다.',
  'Use the pen to draw on the note with a finger, a stylus or the mouse. Each line is saved in your layer; select it to send it to the AI, and press Delete to remove it.': '펜 버튼을 누르고 손가락, 터치펜, 마우스로 노트 위에 그립니다. 선은 하나씩 내 층에 저장됩니다. 선을 고르면 AI 에게 보낼 수 있고, Delete 를 누르면 지웁니다.',
  'Write what should change in the box next to the selection and press Enter or Send. Esc clears the selection.': '고른 곳 옆 칸에 바꿀 것을 적고 Enter 나 보내기를 누릅니다. Esc 는 고른 것을 풉니다.',
  'On a phone: hold a word, drag the handles, then press Use this part. Press Add instead to keep what you selected before.': '휴대폰에서는 낱말을 길게 누르고 손잡이를 끌어 고른 뒤 이 부분 고르기를 누릅니다. 앞서 고른 것도 함께 쓰려면 더하기를 누릅니다.',
  'Move two fingers to zoom and to move the note. While the pen is on, one finger draws and two fingers move the note. Once a stylus touches, fingers do not draw until you press Done.': '두 손가락으로 노트를 확대하고 움직입니다. 펜을 켠 동안에는 한 손가락이 그리고 두 손가락이 노트를 움직입니다. 터치펜이 한 번 닿으면 완료를 누를 때까지 손가락으로는 그려지지 않습니다.',
  'Corrections': '첨삭',
  'The AI marks corrections in color on the note and as numbered cards in the margin. Accept applies a replace, insert or delete to the note; Dismiss closes it. A correction that lost its place can only be dismissed.': 'AI 의 첨삭은 노트 위에 색으로, 여백에 번호가 붙은 카드로 보입니다. 받아들이면 바꾸기, 넣기, 지우기가 노트에 들어가고, 버리면 닫힙니다. 가리키던 곳을 찾지 못하는 첨삭은 버리기만 할 수 있습니다.',
  'Where the cards do not fit next to the note, press a number on the note and its card opens at the bottom. Closed corrections can be shown again with their button; they are gray and only for reading.': '카드가 노트 옆에 들어가지 않는 화면에서는 노트의 번호를 누르면 그 카드가 아래에서 열립니다. 받아들이거나 버린 첨삭은 닫은 첨삭 보이기로 다시 볼 수 있고, 회색으로 보이며 읽기만 합니다.',
  'Save the note as an HTML page that opens on its own (it also fits in another page) or as a PNG picture, with or without the corrections and drawings.': '노트를 혼자 열리는 HTML 페이지(다른 페이지 안에도 넣을 수 있습니다)나 PNG 그림으로, 첨삭과 그림을 넣거나 빼고 저장합니다.',
  'The note has two drawing layers: the AI draws arrows and circles on its layer, and what you draw with the pen goes to your layer. The layers button shows or hides each layer and clears yours.': '노트에는 그림 층이 둘 있습니다. AI 는 자기 층에 화살표와 동그라미를 그리고, 펜으로 그린 것은 내 층에 들어갑니다. 층 버튼으로 층마다 보이거나 감추고, 내 층을 비웁니다.',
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
const getLang = () => lang;

export { KO, t, setLang, getLang };

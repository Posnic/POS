'use strict';
const button = document.querySelector('#begin');
const status = document.querySelector('#status');
let capture;

async function start() {
  button.disabled = true;
  button.textContent = 'Finish';
  status.textContent = 'Waiting for microphone…';
  capture = window.PosnicAssistCapture(() => {
    button.disabled = false;
    status.textContent = 'Listening… Pause to finish.';
  });
  try {
    window.dictationResult = await capture.result;
    button.disabled = true;
  } catch {
    status.textContent = 'Microphone unavailable. Check microphone permission or cancel to return to typing.';
    button.textContent = 'Try again';
    button.disabled = false;
  } finally {
    capture = null;
  }
}
button.onclick = () => capture ? capture.finish() : start();
document.querySelector('#cancel').onclick = () => {
  capture?.abort();
  window.dictationResult = '';
};
window.addEventListener('pagehide', () => capture?.abort());
start();

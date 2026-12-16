// Runs before Tesseract's message listener. Tesseract 7 can load {code, data}
// objects, but its initialize action expects a language string for these files.
{
  const startupActions = new Set(['load', 'loadLanguage', 'initialize']);
  const timer = setTimeout(() => self.close(), 90_000);
  const send = self.postMessage.bind(self);
  self.addEventListener('message', ({ data }) => {
    if (data.action === 'initialize' && Array.isArray(data.payload?.langs)) {
      data.payload.langs = data.payload.langs.map((language) => language.code).join('+');
    }
  });
  self.postMessage = (message, ...transfer) => {
    send(message, ...transfer);
    if (message.action === 'initialize' && message.status === 'resolve')
      clearTimeout(timer);
    if (startupActions.has(message.action) && message.status === 'reject') self.close();
  };
}

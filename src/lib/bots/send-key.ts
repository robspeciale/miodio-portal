// Decides whether a key press in the chat's message box sends the message.
//   * Enter on its own: send.
//   * Shift + Enter: a new line, so do not send.
//   * Enter while picking a suggested word (isComposing, used by Japanese,
//     Chinese and some other keyboards): it only accepts the word.
export function isSendKey(e: { key: string; shiftKey: boolean; isComposing: boolean }): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing;
}

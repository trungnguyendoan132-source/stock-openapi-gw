/** Giá trị ngắn hơn mức này không che: key/token thật dài hơn, giá trị ngắn dễ trùng chữ thường trong câu trả lời */
const MIN_LENGTH = 16;

/** Trả lời của broker chứa nguyên key/token của request thì thay bằng *** (thông báo lỗi còn nằm trong response/nhật ký lệnh/màn hình operator) */
export function hideSecrets(text: string, secrets: string[]): string {
  // Dài trước: giá trị ngắn nằm trong giá trị dài thì giá trị dài được che trọn
  const long = secrets.filter((s) => s.length >= MIN_LENGTH).sort((a, b) => b.length - a.length);
  return long.reduce((t, s) => t.replaceAll(s, '***'), text);
}

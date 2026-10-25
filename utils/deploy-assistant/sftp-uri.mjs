// Shared by the browser and server. Never include the supplied URI in errors.
const invalid = () => {
  throw new Error(
    'URI SFTP inválida. Usa sftp://usuario:contraseña@host[:puerto]/carpeta; codifica los caracteres especiales con % y usa una carpeta absoluta sin segmentos relativos.',
  );
};
export function parseSftpUri(value) {
  try {
    if (typeof value !== 'string' || value.length > 1024 || /[\s\\\x00-\x1f\x7f]/.test(value))
      return invalid();
    const raw = /^sftp:\/\/([^/?#]+)(\/[^?#]*)$/.exec(value);
    if (!raw) return invalid();
    const remoteDir = decodeURIComponent(raw[2]).replace(/\/$/, '');
    if (
      !remoteDir ||
      remoteDir.trim() !== remoteDir ||
      remoteDir.length > 512 ||
      remoteDir.endsWith('/') ||
      /[\\\x00-\x1f\x7f]/.test(remoteDir) ||
      remoteDir.includes('//') ||
      remoteDir.split('/').some((p) => p === '.' || p === '..')
    )
      return invalid();
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (
      !host.includes(':') &&
      !/^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host)
    )
      return invalid();
    const port = url.port || '22';
    const username = decodeURIComponent(url.username),
      password = decodeURIComponent(url.password);
    if (
      !host ||
      url.search ||
      url.hash ||
      !username ||
      username.length > 128 ||
      !password ||
      /[\x00-\x1f\x7f]/.test(username) ||
      /\x00/.test(password) ||
      !/^\d{1,5}$/.test(port) ||
      +port < 1 ||
      +port > 65535
    )
      return invalid();
    return { host, port, remoteDir, username, password };
  } catch {
    return invalid();
  }
}

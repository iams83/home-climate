// Shared by the browser and server. Never include the supplied URI in errors.
export const legacySftpFields = [
  'sftp.host',
  'sftp.port',
  'sftp.rootpath',
  'sftp.username',
  'sftp.password',
];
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
export function migrateSftpProfile(values) {
  if (!values['sftp.uri'] && values['sftp.host'] && values['sftp.rootpath']) {
    const host =
      values['sftp.host'].includes(':') && !values['sftp.host'].startsWith('[')
        ? `[${values['sftp.host']}]`
        : values['sftp.host'];
    const uri = `sftp://${encodeURIComponent(values['sftp.username'] || '')}:${encodeURIComponent(values['sftp.password'] || '')}@${host}:${values['sftp.port'] || '22'}${values['sftp.rootpath'].split('/').map(encodeURIComponent).join('/')}`;
    try {
      parseSftpUri(uri);
    } catch {
      return { ...values };
    }
    values = { ...values, 'sftp.uri': uri };
  }
  if (!values['sftp.uri']) return { ...values };
  // Retain legacy values if a new URI is invalid, allowing the user to repair it.
  try {
    parseSftpUri(values['sftp.uri']);
  } catch {
    return { ...values };
  }
  return Object.fromEntries(
    Object.entries(values).filter(([key]) => !legacySftpFields.includes(key)),
  );
}

export function parseSftpUri(value: string): {
  host: string;
  port: string;
  remoteDir: string;
  username: string;
  password: string;
};

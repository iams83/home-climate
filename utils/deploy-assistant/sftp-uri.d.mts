export const legacySftpFields: string[];
export function parseSftpUri(value: string): {
  host: string;
  port: string;
  remoteDir: string;
  username: string;
  password: string;
};
export function migrateSftpProfile(values: Record<string, string>): Record<string, string>;

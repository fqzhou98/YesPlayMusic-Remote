import { createPrivateKey, randomBytes, scryptSync, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeCredential } from './auth.js';

export const dataDirectory = resolve(process.env.YPM_REMOTE_DATA_DIR
  ?? join(process.env.LOCALAPPDATA ?? homedir(), 'YesPlayMusic-Remote'));

function writeJson(path, value) {
  const temporary = path + '.' + randomBytes(8).toString('hex') + '.tmp';
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}

export function validateConfig(config) {
  const url = new URL(config.origin);
  if (url.protocol !== 'https:' || url.origin !== config.origin || url.username || url.password) {
    throw new Error('访问地址必须是无路径、无凭据的 HTTPS 地址。');
  }
  if (!isIPv4(config.bindHost) || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(config.bindHost)) {
    throw new Error('请选择一个局域网接口的私有 IPv4 地址。');
  }
  if (isIPv4(url.hostname) && url.hostname !== config.bindHost) throw new Error('访问地址的 IP 必须与所选网卡一致。');
  if (!Number.isInteger(config.mcpPort) || config.mcpPort < 1 || config.mcpPort > 65535) throw new Error('MCP 端口无效。');
  const cert = readFileSync(config.certFile);
  const key = readFileSync(config.keyFile);
  const leaf = new X509Certificate(cert);
  const matches = isIPv4(url.hostname) ? leaf.checkIP(url.hostname) : leaf.checkHost(url.hostname, { subject: 'never' });
  if (!matches || !leaf.checkPrivateKey(createPrivateKey(key)) || leaf.validFromDate > new Date() || leaf.validToDate <= new Date()) {
    throw new Error('HTTPS 证书、私钥、有效期或访问地址不匹配。');
  }
  return { cert, key, port: Number(url.port || 443) };
}

export function openConfig(directory = dataDirectory) {
  const read = (file) => JSON.parse(readFileSync(join(directory, file), 'utf8'));
  const config = read('config.json');
  return { config, tls: validateConfig(config), readCredential: () => read('auth.json'), directory };
}

function newKey() {
  const key = process.env.YPM_ADMIN_KEY;
  if (typeof key !== 'string' || key.length < 12 || key.length > 256 || !key.trim()) {
    throw new Error('请提供长度为 12 到 256 字符的启用密钥。');
  }
  return key;
}

function assertSeparateSecrets(credential, token) {
  if (token && scryptSync(token, credential.salt, 32).toString('hex') === credential.hash) {
    throw new Error('启用密钥必须与 MCP Token 不同。');
  }
}

function admin(args) {
  const [action, origin, bindHost, certFile, keyFile, mcpPort = '18888'] = args;
  const authFile = join(dataDirectory, 'auth.json');
  if (action === 'init') {
    if (!origin || !bindHost || !certFile || !keyFile) {
      throw new Error('用法：npm run admin -- init <https-origin> <bind-ip> <cert> <private-key> [mcp-port]');
    }
    const config = { origin: new URL(origin).origin, bindHost, certFile: resolve(certFile), keyFile: resolve(keyFile), mcpPort: Number(mcpPort) };
    if (!/^(https:\/\/[^/?#]+)\/?$/.test(origin) || new URL(origin).username || new URL(origin).password) {
      throw new Error('访问地址必须是无路径、无凭据的 HTTPS 地址。');
    }
    validateConfig(config);
    const configFile = join(dataDirectory, 'config.json');
    const prior = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : null;
    const cred = existsSync(authFile) ? JSON.parse(readFileSync(authFile, 'utf8')) : makeCredential(newKey());
    const token = process.env.YPM_ADMIN_MCP_TOKEN;
    config.mcpToken = token === undefined ? prior?.mcpToken ?? '' : token;
    assertSeparateSecrets(cred, config.mcpToken);
    if (prior && prior.origin !== config.origin) cred.signingKey = randomBytes(32).toString('hex');
    mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    writeJson(authFile, cred);
    writeJson(configFile, config);
    console.log('配置已保存：' + config.origin);
    return;
  }
  if (action === 'revoke' || action === 'rotate-key') {
    const next = action === 'rotate-key' ? makeCredential(newKey()) : {
      ...JSON.parse(readFileSync(authFile, 'utf8')), signingKey: randomBytes(32).toString('hex'),
    };
    if (action === 'rotate-key') {
      const config = JSON.parse(readFileSync(join(dataDirectory, 'config.json'), 'utf8'));
      assertSeparateSecrets(next, config.mcpToken);
    }
    writeJson(authFile, next);
    console.log('已撤销现有浏览器授权。');
    return;
  }
  throw new Error('可用管理操作：init、revoke、rotate-key。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    admin(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

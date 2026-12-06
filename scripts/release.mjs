#!/usr/bin/env node
// dsh-meet2ai 一键发版:
//   node scripts/release.mjs patch          # 0.3.3 -> 0.3.4: build/test/pack/publish/等 tarball/算 sha
//   node scripts/release.mjs 0.4.0           # 指定版本
//   node scripts/release.mjs patch --site ubuntu@your-host   # 顺带把包 + 索引 + 安装页 + 公告推到站点(需要 ssh 免密 + 远端 sudo)
//   node scripts/release.mjs --site-only 0.3.4 --sha <sha256> [--ts <unix秒>]   # 只补推站点
//
// 环境变量:NPM_TOKEN(发布用)、DSH_SITE_SSH(等价于 --site)、DSH_SITE_DIR(默认 /home/ubuntu/meet2ai-dsh)。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REG = 'https://registry.npmjs.org/'
const PKG = 'dsh-meet2ai'
const ROOT = fileURLToPath(new URL('..', import.meta.url))

function log(...a) { console.log('[release]', ...a) }
function fail(msg) { console.error('[release] ' + msg); process.exit(1) }
const WIN = process.platform === 'win32'
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: WIN, ...opts })
}
function runOut(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', cwd: ROOT, shell: WIN, ...opts }).trim()
}

function bump(cur, kind) {
  const [maj, min, pat] = cur.split('.').map(Number)
  if (kind === 'major') return (maj + 1) + '.0.0'
  if (kind === 'minor') return maj + '.' + (min + 1) + '.0'
  return maj + '.' + min + '.' + (pat + 1)
}

async function waitTarball(version, timeoutMs = 15 * 60 * 1000) {
  const url = REG + PKG + '/-/' + PKG + '-' + version + '.tgz'
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url, { method: 'HEAD' })
      if (res.ok) { log('npm tarball 已可用(' + Math.round((Date.now() - started) / 1000) + 's)'); return }
      log('npm 还在暂存审核(' + res.status + '),10 秒后再看…')
    } catch (e) {
      log('查询 npm 失败:' + String(e && e.message || e))
    }
    await new Promise((r) => setTimeout(r, 10000))
  }
  fail('等了 15 分钟 npm tarball 还没出现,去 https://www.npmjs.com/package/' + PKG + ' 看看')
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function siteUpdate(version, sha, ts, sshTarget) {
  const siteDir = process.env.DSH_SITE_DIR || '/home/ubuntu/meet2ai-dsh'
  const tgz = 'dsh-meet2ai-' + version + '.tgz'
  if (!existsSync(join(ROOT, tgz))) fail('本地找不到 ' + tgz)
  log('上传 ' + tgz + ' 到 ' + sshTarget + ':' + siteDir)
  run('scp', ['-q', join(ROOT, tgz), sshTarget + ':' + siteDir + '/'])
  run('scp', ['-q', join(ROOT, 'scripts', 'site-update.py'), sshTarget + ':/tmp/site-update.py'])
  run('ssh', [sshTarget, 'sudo python3 /tmp/site-update.py ' + version + ' ' + sha + (ts ? ' ' + ts : '')])
  log('站点已更新')
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log('用法: node scripts/release.mjs [patch|minor|major|x.y.z] [--site user@host] [--skip-publish] [--skip-site]')
    console.log('      node scripts/release.mjs --site-only x.y.z --sha <sha256> [--ts <unix秒>] --site user@host')
    return
  }
  const siteIdx = args.indexOf('--site')
  let siteSsh = process.env.DSH_SITE_SSH || ''
  if (siteIdx >= 0) { siteSsh = args[siteIdx + 1]; args.splice(siteIdx, 2) }
  const onlyIdx = args.indexOf('--site-only')
  const shaIdx = args.indexOf('--sha')
  const tsIdx = args.indexOf('--ts')
  const skipPublish = args.includes('--skip-publish')
  const skipSite = args.includes('--skip-site')
  const filtered = args.filter((a) => !['--skip-publish', '--skip-site', '--sha', '--ts'].includes(a) && !a.startsWith('--sha=') && !a.startsWith('--ts='))

  if (onlyIdx >= 0) {
    const version = filtered[onlyIdx] || filtered.filter((a) => /^\d+\.\d+\.\d+$/.test(a))[0]
    const sha = shaIdx >= 0 ? args[shaIdx + 1] : ''
    if (!version || !sha) fail('--site-only 需要版本号与 --sha')
    if (!siteSsh) fail('--site-only 需要 --site <user@host>(或 DSH_SITE_SSH)')
    siteUpdate(version, sha, tsIdx >= 0 ? args[tsIdx + 1] : '', siteSsh)
    return
  }

  const pkgPath = join(ROOT, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const kind = filtered.find((a) => /^(patch|minor|major)$/.test(a)) || 'patch'
  const explicit = filtered.find((a) => /^\d+\.\d+\.\d+$/.test(a))
  const version = explicit || bump(pkg.version, kind)
  if (version === pkg.version && existsSync(join(ROOT, PKG + '-' + version + '.tgz'))) {
    fail('版本没变且这个版本的包已经打过了:' + version)
  }

  log('发版 ' + pkg.version + ' → ' + version)
  pkg.version = version
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')

  log('typecheck')
  run('npx', ['tsc', '-p', 'tsconfig.json', '--noEmit'])
  log('测试')
  run('npm', ['test'])
  log('打包')
  run('npm', ['run', 'build'])
  const packOut = runOut('npm', ['pack'])
  const tgz = packOut.split(/\r?\n/).filter(Boolean).pop()
  log('tarball:' + tgz)

  if (!skipPublish) {
    const token = process.env.NPM_TOKEN
    if (!token) fail('缺少 NPM_TOKEN 环境变量(用 Automation token)')
    const dir = mkdtempSync(join(tmpdir(), 'npmrc-'))
    const npmrc = join(dir, '.npmrc')
    writeFileSync(npmrc, '//registry.npmjs.org/:_authToken=' + token + '\nregistry=' + REG + '\n')
    log('发布到 npm')
    try {
      run('npm', ['--userconfig', npmrc, '--registry', REG, 'publish'])
    } catch (e) {
      const msg = String((e && e.stderr) || (e && e.message) || e)
      if (/E409|previously staged/i.test(msg)) log('这个版本已经在 npm 暂存审核里了,直接等它出包')
      else throw e
    }
    await waitTarball(version)
  }

  const sha = sha256(join(ROOT, tgz))
  const manifest = { version, sha256: sha, tarball: tgz, publishedAt: new Date().toISOString() }
  writeFileSync(join(ROOT, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  log('sha256 ' + sha)
  log('清单写入 release-manifest.json')

  if (siteSsh && !skipSite) siteUpdate(version, sha, '', siteSsh)
  else log('站点这一步没做:加 --site <user@host> 或让我(agent)用远程工具推')
  console.log('')
  console.log('npm     : https://www.npmjs.com/package/' + PKG + '/v/' + version)
  console.log('直链    : https://meet2ai.com/dsh/' + tgz)
  console.log('sha256  : ' + sha)
}

main().catch((e) => fail(e && e.stack || String(e)))

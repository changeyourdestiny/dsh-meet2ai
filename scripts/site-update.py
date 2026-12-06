#!/usr/bin/env python3
"""把某个已发布的 dsh-meet2ai 版本推到 meet2ai.com/dsh/。

用法(在服务器上以 root 跑):site-update.py <version> <sha256> [publishTimestamp]
"""
import json, re, subprocess, sys, os, shutil

HOME = '/home/ubuntu/meet2ai-dsh'
WEB = '/var/www/meet2ai-dsh'
BT = chr(96)
MYSQL_BASE = ['new-api-mysql', 'mysql', '--default-character-set=utf8mb4', '-uroot', '-pjtborn1986J', 'new-api', '-N', '--raw']


def mysql_run(extra_args, input_text=None):
    cmd = ['docker', 'exec'] + (['-i'] if input_text is not None else []) + MYSQL_BASE + extra_args
    return subprocess.run(cmd, capture_output=True, text=True, input=input_text)

def sh(cmd, **kw):
    return subprocess.run(cmd, shell=True, capture_output=True, text=True, **kw)

def main():
    if len(sys.argv) < 3:
        print('usage: site-update.py <version> <sha256> [publishTimestamp]')
        return 2
    version, sha = sys.argv[1], sys.argv[2]
    ts = int(sys.argv[3]) if len(sys.argv) > 3 else None

    tgz = os.path.join(HOME, 'dsh-meet2ai-%s.tgz' % version)
    if not os.path.exists(tgz):
        print('missing tarball:', tgz)
        return 1

    shutil.copy(tgz, os.path.join(WEB, 'dsh-meet2ai-%s.tgz' % version))
    sh('chmod 644 %s' % os.path.join(WEB, 'dsh-meet2ai-%s.tgz' % version))

    idx_path = os.path.join(HOME, 'index.json')
    idx = json.load(open(idx_path, encoding='utf-8'))
    plugin = idx['plugins'][0]
    old_versions = [v['version'] for v in plugin['versions']]
    if ts is None:
        ts = plugin['versions'][0].get('publishTimestamp') or 0
    plugin['versions'] = [{
        'version': version,
        'publishTimestamp': ts,
        'source': {'type': 'npm'},
        'engines': {'dsh': '>=0.2.0-rc.1 <0.3.0-0'},
    }]
    json.dump(idx, open(idx_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    open(idx_path, 'a', encoding='utf-8').write('\n')
    shutil.copy(idx_path, os.path.join(WEB, 'index.json'))
    sh('chmod 644 %s' % os.path.join(WEB, 'index.json'))

    html_path = os.path.join(HOME, 'index.html')
    html = open(html_path, encoding='utf-8').read()
    html = re.sub(r'dsh-meet2ai-\d+\.\d+\.\d+\.tgz', 'dsh-meet2ai-%s.tgz' % version, html)
    html = re.sub(r'v\d+\.\d+\.\d+', 'v%s' % version, html)
    html = re.sub(r'sha256:[0-9a-f]{64}', 'sha256:%s' % sha, html)
    open(html_path, 'w', encoding='utf-8').write(html)
    shutil.copy(html_path, os.path.join(WEB, 'index.html'))
    sh('chmod 644 %s' % os.path.join(WEB, 'index.html'))

    key = BT + 'key' + BT
    val = BT + 'value' + BT
    q = "SELECT " + val + " FROM options WHERE " + key + "='console_setting.announcements'"
    r = mysql_run(['-e', q])
    out = r.stdout.strip()
    if out.startswith('['):
        ann = json.loads(out)
        changed = False
        for item in ann:
            if 'dsh-meet2ai-' in item.get('content', ''):
                new_content = re.sub(r'dsh-meet2ai-\d+\.\d+\.\d+\.tgz', 'dsh-meet2ai-%s.tgz' % version, item['content'])
                if new_content != item['content']:
                    item['content'] = new_content
                    changed = True
        if changed:
            data = json.dumps(ann, ensure_ascii=False)
            sql = "UPDATE options SET " + val + " = CONVERT(UNHEX('" + data.encode('utf-8').hex() + "') USING utf8mb4) WHERE " + key + "='console_setting.announcements';"
            mysql_run([], input_text=sql)
            print('announcement updated (takes effect within 60s)')
    print('site updated to %s (sha256 %s), old versions: %s' % (version, sha, ', '.join(old_versions)))
    return 0

if __name__ == '__main__':
    sys.exit(main())

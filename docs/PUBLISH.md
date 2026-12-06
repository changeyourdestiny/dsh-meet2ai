# dsh-meet2ai 发布与安装

目标:用户装好 DSH 桌面版后,**不装任何商店插件**,粘一行地址就能装上 meet2ai。

---

## 一、最省事的路:直链安装(已验证)

DSH 桌面版自带 **设置 → 插件 → 添加插件**,输入框接受:

- npm 包名(`dsh-meet2ai`、`@作者/包名`)
- GitHub 仓库地址
- 本机目录路径(绝对路径)
- **http(s) 的 .tgz 直链**(后端 `parseInstallSpec` 认 `TARBALL_SPEC`,pnpm 直接下载;已在 0.3.1 上实测通过)

所以我们把包放在自己站上,用户只要:

```
https://meet2ai.com/dsh/dsh-meet2ai-0.3.1.tgz
```

1. 设置 → 插件 → 添加插件,粘贴上面这行 → 安装
2. 重启 DSH(插件随启动加载)
3. 设置 → meet2ai:用站点邮箱登录一次,自动按分组建好全部 Key

安装说明页(可直接发给用户):<https://meet2ai.com/dsh/>

### 包放在哪

- 源文件:`/home/ubuntu/meet2ai-dsh/`
- 对外目录:`/var/www/meet2ai-dsh/`(nginx `location /dsh/`,见 `conf.d/foreign_ai.conf`)
- 同目录还有:`index.json`(市场索引)、`icon.svg`、`index.html`(安装页)

### 发新版本要做的

```bash
npm version patch && npm run build && npm test && npm pack
# 把新的 dsh-meet2ai-x.y.z.tgz 上传到 /var/www/meet2ai-dsh/
# 改 index.html 里的版本号/地址/sha256,改 index.json 的 version
```

旧版本包别删,老用户升级前还得能下到。

---

## 二、进「发现」市场(可选,要 npm 或 Git)

DSH 的市场索引格式只接受两种来源:**npm 注册表** 和 **git 仓库 + 40 位 commit**,
没有「tarball 直链」这一种。所以想出现在「发现」里,必须先做下面之一:

```bash
npm publish --access public     # 包名 dsh-meet2ai
```

或把源码推到一个公开 Git 仓库并打 tag/commit。

之后自建索引(本仓库已生成好样例):

```
https://meet2ai.com/dsh/index.json
```

用户在 **插件 → 发现 → 插件索引 → 添加索引源** 填这个地址,搜「中转站」「meet2ai」就能一键装。

`index.json` 结构(format 1,节选):

```json
{
  "format": 1,
  "title": { "en": "meet2ai relay", "zh-cn": "meet2ai 中转站" },
  "metadata": { "categories": {}, "labels": {}, "sortKeys": {} },
  "plugins": [{
    "name": "dsh-meet2ai",
    "metadata": { "keywords": ["中转站", "meet2ai"], "labels": [], "sortKeys": {} },
    "versions": [{ "version": "0.3.1", "publishTimestamp": 1796537000,
                   "source": { "type": "npm" },
                   "engines": { "dsh": ">=0.2.0-rc.1 <0.3.0-0" } }]
  }]
}
```

---

## 三、本地跑通 / 发版检查

```bash
npm install
npm run build     # tsc 出声明 + esbuild 打包 lib/index.js
npm test          # 55 条用例
npm pack          # dsh-meet2ai-x.y.z.tgz
```

装到本机试(有 dsh CLI 时):

```bash
dsh plugin --profile desktop add ./dsh-meet2ai-x.y.z.tgz
```

没有 CLI 就用桌面版 UI 走直链,效果一样。

`package.json` 里这几项不能少:

| 字段 | 值 | 作用 |
| --- | --- | --- |
| `main` / `exports["."]` | `./lib/index.js` | 服务端插件入口 |
| `exports["./client"]` | `./client/index.js` | 设置页/会话栏 UI |
| `dsh.bundle.patch` | `./cordis.patch.yml` | cordis 注入行,id 必须等于包名 |
| `dsh.client.platform` | `web` | 声明 web 客户端插件 |
| `engines.dsh` | `>=0.2.0-rc.1 <0.3.0-0` | 与市场索引一致 |
| `files` | `lib, client, cordis.patch.yml, README.md, icon.svg, docs` | 只发必要文件 |

---

## 常见坑

| 现象 | 原因 |
| --- | --- |
| 装完设置页没有 meet2ai | 没重启 DSH;或 `exports["./client"]` 缺失、`__ModuleLoader__.load` 的 id 与包名不一致 |
| 提示「无法识别这个包名或地址」 | 直链必须以 `http(s)://` 开头、以 `.tgz` 结尾;相对路径不接受 |
| 提示「所有安装源都无法连接」 | 它去连 npm 源了;换成直链(不经过 npm 源) |
| 装上了但没模型 | 面板里没登录,或站点没有可用分组 |
| 面板 403 来源校验失败 | 反向代理没保留原始 Host,需要转发 `X-Forwarded-Host` |

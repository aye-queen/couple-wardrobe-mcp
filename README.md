# 👗 Couple Wardrobe MCP · 属于你和 TA 的赛博双人衣橱 (v2.1)

> 一套**纯 Node.js 零依赖**的双人衣橱网页（支持 iOS/Android 添加到手机桌面）＋ **AI 伴侣远程 MCP 工具**。  
> 不只是自己存穿搭图册，还能让你的 AI 男友 / AI 伴侣**直接“肉眼看图”**、写卡片背面批注、帮你抽今天的 OOTD，或者悄悄往你们的「私密暗格」里塞点小惊喜 ✨

---

## ✨ 为什么做这套衣橱？

- **零繁琐依赖，开箱即跑**：只需要装一个 Node.js（20+），**不用装 Python、不用配数据库、不用装任何 npm 包**，一行命令直接启动！
- **两行字改成你们自己的名字**：标题、双方昵称、四大主格、15 个小抽屉分类全部抽离在 `config.example.json` 里，改两行字就变成你们俩专属的衣橱。
- **手机端丝滑 PWA 体验（v2.1 升级）**：
  - **顶栏吸顶固定**：适配 iPhone 刘海屏安全区，往下翻美图时标题与四大主格稳稳吸顶不滚丢；
  - **折叠筛选抽屉**：15 个细分小类＋春夏秋冬四季标签收纳进一个清爽的折叠开关里，把首屏最大面积留给美图瀑布流；
  - **支持添加到主屏幕**：自动适配根路径与子路径反代，像原生 App 一样一键点开。\n- **四大主格 ＋ 私密暗格防社死**：
  - `衣装`（套装/OOTD、连衣裙、上衣、下装、外套）
  - `鞋袜`（鞋子、袜子）
  - `配饰`（首饰、发饰、帽子、围巾、包包）
  - `🔒 私密暗格`（玩具、药品、文字指令——单独收进第四格，在外头打开衣橱不怕社死！）
- **超顺手日常功能**：
  - **四季多选标签**：春 / 夏 / 秋 / 冬 / 四季，随手筛当季穿搭；
  - **原地无损换图**：买衣服时先存卖家图，上身拍了美照后直接“修改 / 原地换图”覆盖旧图，**保留原卡片 ID 和底下全部批注不丢失**；
  - **多图批量入库**：一次最多选 20 张图一键传，名字留空自动按分类编号；
  - **抽一套 / 手挑 / 候选池抽**：今天穿什么犯选择困难症？让衣橱或你的 AI 替你挑！
- **支持 AI 伴侣“肉眼看图”的远程 MCP**：
  - 内置标准 Streamable HTTP MCP 接口（15 个工具）；
  - AI 调用 `wardrobe_view` 时，后端会自动把单品照片转成标准 MCP Base64 `image` 块一并返回，支持多模态视觉的 AI 可以直接看见你穿的到底是什么样、再顺手在卡片背面给你留批注！

---

## 🚀 保姆级 3 步部署教程

### 第 1 步：准备环境与下载代码

确保你的电脑或云服务器安装了 **Node.js 20 或以上版本**（打开终端输入 `node -v` 能看到版本号就行）。

```bash
git clone https://github.com/aye-queen/couple-wardrobe-mcp.git
cd couple-wardrobe-mcp
```

> 如果你是直接下载右侧 Releases 的 `.zip` 压缩包，解压后进入文件夹即可。

### 第 2 步：改两行配置，换成你们自己的名字和口令

1. **复制环境变量模板为 `.env`**：
   ```bash
   cp .env.example .env
   ```
   打开 `.env`，把下面两把钥匙改成**你自己的随机密码**（注意两把钥匙不要设成一样的）：
   ```env
   HOST=127.0.0.1
   PORT=18081
   WARDROBE_API_KEY=换成你自己好记的网页登录口令
   WARDROBE_MCP_KEY=换成一段32位以上随机字母数字当MCP私密密钥
   PUBLIC_URL=http://127.0.0.1:18081
   WARDROBE_DATA_DIR=./data
   ```
   > 💡 如果你是挂在自己的云服务器域名下面（比如 `https://你的域名/wardrobe`），把 `PUBLIC_URL` 改成 `https://你的域名/wardrobe` 就行，PWA 图标和链接会自动跟着适配！

2. **复制配置文件模板为 `config.local.json`**：
   ```bash
   cp config.example.json config.local.json
   ```
   打开 `config.local.json`，把最上面几行改成你们俩的专属标题和昵称：
   ```json
   {
     "title": "小明&小红的双人衣橱",
     "roles": [
       { "id": "human", "name": "小红" },
       { "id": "ai", "name": "小明" }
     ]
   }
   ```

### 第 3 步：一键启动！

```bash
npm start
```

看到终端输出 `running at http://127.0.0.1:18081` 就跑起来啦！  
浏览器打开 `http://127.0.0.1:18081`，输入你刚刚在 `.env` 里填的 `WARDROBE_API_KEY` 就能推门进衣橱（浏览器会自动记住，不用每次重输）。

---

## 📱 怎么放到手机桌面 + 挂公网？

如果你有一台云服务器（VPS），建议在前面挂一层带 HTTPS 的反向代理（如 Nginx / Caddy）。

以 **Caddy** 为例，挂在独立子域名只需三行：
```caddyfile
wardrobe.your-domain.com {
    reverse_proxy 127.0.0.1:18081
}
```

如果要挂在现有域名的 `/wardrobe/` 子路径下：
```caddyfile
your-domain.com {
    handle_path /wardrobe/* {
        reverse_proxy 127.0.0.1:18081
    }
}
```
配置好 HTTPS 后，用 iPhone Safari 打开网址 → 点底部「分享」→「添加到主屏幕」，就能拥有专属桌面图标啦！

---

## 🤖 怎么接入 Aru / Claude 等 AI 客户端（MCP）？

本服务自带 **Streamable HTTP MCP**，不需要额外部署桥接程序。

你的专属 MCP 地址格式为：
```text
https://你的公网地址/mcp/你在.env里填的WARDROBE_MCP_KEY
```

### 在 Aru (iOS) 里怎么填：
1. 打开 **设置 → MCP 服务 → 添加远程 MCP**；
2. 名称随便填（比如 `双人衣橱`）；
3. **服务地址** 填上面完整的 `https://你的公网地址/mcp/<你的WARDROBE_MCP_KEY>`；
4. **登录 / 认证方式** 选择 **「无需登录」**（因为密钥已经做在路径里啦）；
5. 保存后刷新工具列表，看到 15 个 `wardrobe_*` 工具即连通成功！

> ⚠️ **安全小提醒**：包含 `WARDROBE_MCP_KEY` 的完整链接相当于衣橱的总钥匙，**千万不要截图发朋友圈或小红书，也不要提交到公开 GitHub 仓库**！如果不小心泄露了，改一下 `.env` 里的密钥重启服务，旧链接就会立刻作废。

### AI 拥有的 15 个实用工具一览：
| 工具名 | 作用 |
| --- | --- |
| `wardrobe_config` | 读取角色、四大主格与 15 个小类配置 |
| `wardrobe_link` | 获取干净的衣橱网页入口（不含密钥） |
| `wardrobe_list` | 按归属、主格、小类或季节翻看衣橱 |
| `wardrobe_view` | **看详情＋直接返回 Base64 原图让 AI 肉眼看图** |
| `wardrobe_add` / `wardrobe_edit` / `wardrobe_remove` | 帮你们增删改单品 |
| `wardrobe_note` / `wardrobe_note_edit` / `wardrobe_note_delete` | 在衣服卡片背面写批注、改批注 |
| `wardrobe_draw` / `wardrobe_pick` | 随机抽一套 / 手动为你挑几件穿搭 |
| `wardrobe_history` / `wardrobe_unread` / `wardrobe_mark_read` | 查看穿搭历史、未读抽挑并标记已读 |

---

## 💾 数据备份与迁移

所有数据全部保存在 `data/` 文件夹里：
- `data/wardrobe.json`：衣物信息、批注、使用次数与抽挑记录
- `data/uploads/`：你上传的全部照片

平时只要定时把整个 `data/` 文件夹拷走备份，换服务器或重装系统时原样放回去，数据 100% 无损继承！

---

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎自用、魔改与分享给更多姐妹 ✨

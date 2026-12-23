# 电话工作台

打英文客服电话时，可以按通话进度查看中英对照短句和美式音标。接入实时通话后，可以看双方字幕、输入中文拟答，也可以回看通话记录。

## 直接打开页面

下载仓库后，用浏览器打开 [电话工作台.html](outputs/电话工作台/电话工作台.html)。通话场景、常用短句和个人资料可以离线编辑。资料栏已留空，场景中的日期、经历和电话号码是示例，请按自己的情况核实。

## 在 Mac 上使用实时通话

本版附带的两个程序面向 Apple 芯片，构建目标为 macOS 27.2。`phone` 依赖 Homebrew 的 `openssl@4`。通话使用 Callcentric 的 101 分机，耳机匹配 YYK-Q16。其他设备可查看 [通话源码](work/电话工作台/Callcentric/phone.cpp) 和 [构建脚本](work/电话工作台/Callcentric/build.zsh)。

1. 准备 Google Chrome、Python 3 和系统英语语音识别资源。
2. 将自己的 SIP 登录名和分机密码分两行保存在本机 `~/.codex/secrets/callcentric-mac101`，仅允许自己读写。登录名为包含分机号的 14 位数字。
3. 按所选翻译服务设置环境变量 `OPENAI_API_KEY` 或 `DEEPSEEK_API_KEY`。
4. 从仓库根目录运行以下命令。随附的双击启动文件使用原开发环境的 `local-tools`，一般环境可直接运行 Python。

```sh
cd work/电话工作台/Callcentric
python3 -BS live.py
```

打开页面后，点击「拨号」才会呼叫。通话和模型调用可能产生费用。详见[实时通话说明](work/电话工作台/Callcentric/README.md)。

## 个人数据

转写在本机进行。翻译会发送待译文字，自动拟答会使用最近最多 20 句双方对话。核验敏感信息时可暂停转写。通话文字记录保存在本机的 `private/` 目录。

保存独立 HTML 会把填写的资料写进文件。请把个人版本留在仓库外，分享前检查文件内容。

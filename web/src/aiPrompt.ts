/**
 * 复制给 AI 的接入提示词 —— 独立成模块的理由是**它是一份会随能力增长的契约文本**：
 * 每新增一个能力（服务组、自启、崩溃看护…）都要在这里加一条，写在 `App.tsx` 里会让
 * 页面文件被一段越来越长的字符串撑爆，而这段文案与任何页面逻辑都无关。
 *
 * 权威文档是服务端 `docs/AI-INTEGRATION.md`；这里只保留「最短够用」的那些要点 ——
 * 提示词太长反而没人读。
 */
/** 一段简短提示词：告诉 AI 「接入 HX-Webx」，具体细节让 AI 需要时再看完整文档 */
export const AI_PROMPT = `【接入 HX-Webx 本地服务注册中心】
你启动本地服务后，请通过 HTTP API 把它注册到 HX-Webx，我就能在面板上看到/访问它。
关键点（细节见服务端 docs/AI-INTEGRATION.md，用到时再查）：
1. 启动服务【前】先查端口是否冲突：GET /api/ports/:port ，used=true 就换端口，别硬上。
2. 服务启动成功并确认可响应后，再注册：POST /api/services
   body 里带 name、port；建议带上 host、healthPath、description、source。
   若这个服务以后要反复起，请一并带上 workdir（项目绝对路径）与 startCommand（启动命令）——
   这样我在面板上就能直接「启动 / 停止 / 看日志」，不用再开终端。
   改已有的一项用 PUT /api/services/<name>（body 同上但不含 name，name 在 URL 上且不可改）；
   只改声明、不动进程。别用"先 DELETE 再 POST"来改配置 —— 那会把该服务从所有服务组里摘掉。
3. 告诉我注册名，我能用 /proxy/<name>/ 直达你的服务，不用记端口。
4. 注册项配了 startCommand 的话，重启用 POST /api/services/<name>/start，
   停止用 POST /api/services/<name>/stop，看日志用 GET /api/services/<name>/logs?tail=200；
   不要自己另造一套启动逻辑。
4b. 一个项目的前端+后端要一起起停时，用服务组：POST /api/groups 带上 members（顺序即启动顺序），
   之后 POST /api/groups/<组名>/start | /stop 一键整组；勾 autostart=true 则服务端启动时自动拉起。
4c. 该注册的是「浏览器能打开的那个 HTTP 端口」——前端 dev server 的端口，不是后端 API 端口。
4d. 崩溃自愈看护是自动的：面板启动过的服务异常退出会被自动拉起，1 分钟内连崩 3 次则熔断并停用看护。
   你要查"刚才出了什么事"用 GET /api/ops/events（可带 level/service/day 过滤），
   那记的是编排层动作（谁在什么时候崩/重启/熔断），服务自己的输出仍在 /api/services/<name>/logs。
5. 用完清理（两件事，别混）：杀进程用 POST /api/services/:name/kill
   （signal=SIGTERM 优雅 / SIGKILL 强杀），**两种都保留注册项**；
   要让它从列表里消失、且确实不要了，再单独 DELETE /api/services/:name（不杀进程）。
注册前后都按需调用，遇到字段报错就按返回的 ok:false + error 修正。`;

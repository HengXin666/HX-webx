# Agent Note: 回环地址按 IPv4/IPv6 双栈探测, 而不是相信 host 字面量

Status: implemented

## Problem

注册项里的 `host` 长期被当成"就是那个地址"直接用:
健康检查拼 `http://${host}:${port}${healthPath}`, 代理直接把同一串交给
http-proxy-middleware 当 target, 图标发现也用它做基址。

但 `localhost` / `127.0.0.1` / `::1` 这三个写法表达的是**同一件事: 本机回环**,
而一个进程只监听其中之一。Node 把 `localhost` 解析到哪一族由运行时 DNS 顺序决定,
于是踩到:

- `jungle-web` 注册成 `127.0.0.1:28218`, 但 Vite 默认只监听 `[::1]:28218`
  (`ss -ltn` 显示 `[::1]:28218`, 而 `curl 127.0.0.1:28218` 连不上、`curl [::1]:28218` 通)。
- 后果是面板上这个服务**永远显示离线**, 卡片没有图标, `/proxy/jungle-web/` 回 502 ——
  而用户用浏览器打开 `http://localhost:28218` 明明是好的。这种"面板说坏了、实际是好的"
  最消耗信任: 用户会先去怀疑服务本身。

值得记下来的是它**不会以超时告终**: 回环上没人监听是立即 `ECONNREFUSED`,
所以多试一栈几乎不花时间 —— 这决定了下面选"直接都试"而不是"探测+缓存"是划算的。

## Decision

把三个回环写法视为同一件事, 探测时两栈都试, 且**先试用户写的那一族**:

```ts
candidateHosts('::1' | '[::1]') -> ['[::1]', '127.0.0.1']
candidateHosts('127.0.0.1')     -> ['127.0.0.1', '[::1]']
candidateHosts('localhost')     -> ['localhost', '127.0.0.1', '[::1]']
candidateHosts(其他)            -> [host]        // 局域网名/域名不猜
```

- `checkHealth` 逐个候选试, 任一通即在线 (回环快失败, 代价可忽略)。
- 图标发现对每个候选基址依次找, 谁有图标用谁。
- **代理不能这样**: http-proxy-middleware 只接受一个固定 target 字符串。所以
  `routes/proxy.ts` 先用**单基址**的 `checkHealthUrl` 选出真正连通的那一个并缓存;
  代理报错时丢掉缓存, 下次重探 (服务重启可能换了栈)。

这里有个必须踩过一次才会发现的坑: 一开始代理选基址时用的是 `checkHealth`,
而它会替你把两栈都试一遍 —— 于是**第一个基址明明不通, 函数也返回 true**,
代理永远被指向错的那一栈。为此专门拆出了只探单个基址的
`checkHealthUrl`; "两栈都试"与"只试这一个"必须是两个不同的函数。

## Alternatives considered

- **什么都不做, 让注册方写对地址** — 确实是对的用法: 一份注册声明应该如实描述服务。
  但 `localhost` 本身就是最常见的写法, 而"写 localhost 会随机失败"不是使用者能预期的;
  面板的价值正在于**如实测量**, 它把测量方式的缺陷当成服务的缺陷报出去, 是它自己的 bug。
- **探测两栈后把结果写回 registry.json** — 一次探测永久生效, 之后零开销。否决:
  注册表是用户手写的声明 (见 service-icons 那篇同样的取舍), 由程序回写会让它不再可信;
  而且服务换栈重启后写回的值就是错的, 还要额外的失效逻辑。
- **统一在注册时把 host 规范化成 IPv4** — 简单, 但把 IPv6-only 的服务直接改坏,
  是从"报错的地址"变成"错误的地址"。
- **给代理固定用 `localhost` 而不做探测** — 省掉缓存与失效逻辑。但 `localhost` 解析哪一族
  恰恰是不确定的那个变量; 把它交给运行时等于把问题换个位置发生。
- **只在健康检查里双栈, 代理保持原样** — 改动最小。但会造出最糟的状态:
  卡片显示"在线", 点进去代理 502。面板的两种呈现必须对同一件事说同一句话。

## Consequences

- 非回环主机的行为完全不变 (`candidateHosts` 原样返回), 局域网多机部署不受影响。
- 回环服务每次探测最多多花一次"立即被拒"的时间; `checkHealth` 因此比之前多一次
  `fetch` 的可能性, 但不是多一次**超时**。
- 代理侧的 `resolvedBase` 是**按服务名**缓存的进程内状态: 服务重启换了监听栈时,
  要等一次代理失败才会重探。这是刻意的取舍 —— 与其每次请求都探活, 不如让失败来驱动。
- 该缓存不在 `data/` 里, 容器重启即清空, 不会留下过期事实。
- `checkHealth` 与 `checkHealthUrl` 语义不同 (前者"有没有任一栈通", 后者"这一个通不通"),
  调用方必须选对 —— 用错的那个会得到一个看起来正常但方向错误的 target。

## Testing

`npm --prefix server run typecheck`。实证 (Vite 只监听 `[::1]` 的 `jungle-web`):

```
容器内: checkHealthUrl('http://127.0.0.1:28218') -> false
        checkHealthUrl('http://[::1]:28218')     -> true
修复前: 面板 offline, icon 404, /proxy/jungle-web/ 502
修复后: 面板 online,  icon 200 (1030B favicon.svg), /proxy/jungle-web/ 200
```

其余服务的双栈回归: `freebuff-rotator` / `hx-email` / `cf-register` / `gh-registrar-web` /
`hx-browser` 图标均 200, 代理均 200; `gh-registrar-api` (纯 JSON API, 本就无 favicon)
与离线的 `jungle-api` 仍回 404, 前端显示占位字母。

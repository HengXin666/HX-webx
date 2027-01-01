# Agent Note: 服务声明自己走的 hx-pxy 出口组, 卡片显示

Status: implemented

## Problem

Issue #45 (来自 hx-pxy#245)。机主: "我想知道本地的哪些服务用了它, 是谁去接入的。难道它不会在 HX-WebX 上显示属于哪个服务吗? ... 我就想可视化地知道啊。"
本机服务经 hx-pxy 中转页的代理服务 (监听器) 接入出口组, 但注册表只有名字, 端口, 启动命令, 服务卡片看不出它出网走哪里。

## Decision

- 注册项加可选 `egressGroup` (hx-pxy 出口组名, 最多 64 字符)。`POST` / `PUT /api/services` 缺省沿用已存的值, `null` 或空串清除, 所以 AI 重复注册不会抹掉人在面板上补填的值。
- 服务卡片与详情页头部显示 "出口 <组名>" 徽标, 没声明时不显示; 注册 / 编辑表单有 "出口组" 一栏。
- 只是声明: 面板不连 hx-pxy, 不核对。hx-pxy 那边由用量采样自动认出 "谁在用" (hx-pxy#248), 两边对上是 #45 的阶段 2。

## Alternatives considered

- 什么都不做, 看 hx-pxy 出口组页的 "谁在用": 最强理由是零改动, hx-pxy#248 已经按进程列出使用者。否决: 那边写的是进程名 (node, python3), 机主要在服务卡片上看到服务名和它走的组。
- 面板直接调 hx-pxy 接口按 pid 推出出口组: 最强理由是不会过期。否决 (这次): 要给面板 hx-pxy 的令牌和跨容器访问, 面板承载 hxoad, 改动面大; 留作 #45 阶段 2。
- 存完整代理地址 (`egressProxy`): 能直接复制 `http_proxy`。否决 (这次): 地址由 hx-pxy 中转页给出, 两处存一份会不一致; 组名是机主要看的东西。

## Code

- `server/src/routes/api.ts`
- `web/src/pages/services/ServiceCard.tsx`

## Consequences

- `data/registry.json` 的注册项可能多一个 `egressGroup` 字段; 旧注册不受影响。
- 声明可能过期 (服务换了代理而没改注册), 面板不提示, 直到阶段 2。

## Testing

- `server/test/egress-group.test.mjs`: 注册带组, 重复注册不带时保留, `null` 清除, 超长截断。

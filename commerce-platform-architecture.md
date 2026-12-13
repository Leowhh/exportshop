# 跨境商城底座 · 技术与功能架构

> 摘要：面向海外独立站的通用可复用商城接入底座与 AI 融合套件，用来给任意技术栈的已有品牌独立站无缝接入完整跨境交易闭环且零污染原站视觉风格。底座不预设客户的主体所在地、目标市场或发货方式：每个客户写一份租户配置，底座按配置组合收款、税务、物流、通知、客服等适配器。商城引擎用 Medusa v2，附带面向 AI 编程助手的标准化融合套件（`ai-integration/`）以及基于 MIT 开源 `medusajs/nextjs-starter-medusa` 改造的通用演示与测试商城。按章节查，不必整份读。

更新：2026-12-13 · 状态：**v2.0 正式版（零历史包袱 · 通用独立站融合架构）**

---

## 1. 目标与范围

**目标**：同一套代码支撑多个客户品牌的海外商城。新客户接入时只写配置和种子数据，必要时补一个适配器，不改平台核心代码。

**底座提供**：商品、价格、库存、购物车、结账、收款、税、订单、物流、售后、账号、营销、通知、客服、合规接口，跨框架同源接入 SDK（`storefront-sdk`），零样式污染的可嵌入交易组件库（`storefront-kit`），面向客户方 AI 助手的自动化对接套件（`ai-integration/`），以及通用开源改造演示站（`apps/demo-storefront`）。

**底座不提供**：各客户独立站自身的品牌视觉、内容 CMS 与营销落地页，这些保留在客户自己的站点仓库里，商城组件通过 CSS 变量与作用域隔离无损融入。

---

## 2. 架构原则

| 编号 | 原则 | 说明 |
| --- | --- | --- |
| A-01 | **商城引擎用 Medusa v2**（当前 2.23.2）+ PostgreSQL + Redis | 内置商品、库存、订单、支付、物流、客户、促销、税等模块；工作流、事件、模块关联、后台扩展都是官方机制 |
| A-02 | **租户数据隔离**：每个租户独立一个 Medusa 实例和数据库 | 收款账号、客户数据、订单互不可见；平台代码对所有租户相同 |
| A-03 | **平台能力做成插件和包**，租户只放配置 | 升级时只改版本号；租户目录里不写业务代码 |
| A-04 | **配置驱动，不为单个客户开分支**（`tenant.config.ts`） | 新情况先看能不能用配置表达，不能再加适配器 |
| A-05 | **第三方一律走适配器**，每类能力至少两种实现 | 服务商可用性因主体所在地而异，例如 Stripe 支持香港主体、不支持中国大陆主体 [^stripe-cn] |
| A-06 | **浏览器不直连 Medusa**，只访问官网同源的服务端接入层 | 密钥不出服务端，购物车和订单 Cookie 由服务端 HMAC 签名，错误码统一，默认挂载于 `/api/commerce/*` 避免与宿主路由冲突 |
| A-07 | **官网技术栈不限且零样式污染** | 接入层基于 Web Standard Fetch 核心适配 Next.js / Astro / Express / Node HTTP；前端组件严禁全局 CSS Reset，采用 `@layer exportshop` 与 `--es-*` 变量自动继承宿主风格 |
| A-08 | **金额以服务端为准** | 价格、库存、运费、税、优惠在结账时由后端重新计算；前端只负责展示 |

---

## 3. 分层架构

```
┌──────────────────────────────────────────────────────────────┐
│ ① 客户站点层   客户官网（任意技术栈）                           │
│                └─ storefront-kit（可选）：购物袋/结账/订单/账号页 │
├──────────────────────────────────────────────────────────────┤
│ ② 接入层       storefront-sdk（官网同源 Node 服务端）            │
│                目录整形 · 购物车/订单签名 Cookie · 错误码 · 回调转发 │
├──────────────────────────────────────────────────────────────┤
│ ③ 商城核心层   Medusa v2 内置模块                               │
│                + commerce-core 插件（销售方式、多语言、报关、快照…）│
│                + 工作流 / 事件订阅 / 定时任务 / 后台扩展          │
├──────────────────────────────────────────────────────────────┤
│ ④ 适配层       payment-* · tax-* · fulfillment-* · tracking-*    │
│                notification-* · support-* · inquiry-*           │
├──────────────────────────────────────────────────────────────┤
│ ⑤ 第三方服务   Stripe · PayPal · Airwallex · 4PX/云途 · ShipStation│
│                Avalara · Resend/SendGrid · Chatwoot · 物流跟踪 …  │
└──────────────────────────────────────────────────────────────┘
          配置贯穿各层：tenant.config.ts → 开通脚本 → 运行时
```

依赖方向只能从上往下。适配层只实现 Medusa 的 Provider 接口，核心层不直接引用任何第三方 SDK。

---

## 4. 功能架构

"内置"指 Medusa 自带的模块，"扩展"指平台要自己开发的部分。

| 功能域 | 主要功能 | 内置 | 扩展 |
| --- | --- | --- | --- |
| **商品** | 品类、商品、规格、选项、图片、上下架、多销售渠道、多语言 | Product、Sales Channel、File、Translation（`@medusajs/translation`） | 销售方式、展示排序、报关字段；后台的结构化编辑小组件 |
| **价格** | 多币种定价、价格表、按区域定价、含税/不含税展示 | Pricing、Region、Currency | 汇率辅助定价工具（可选） |
| **库存** | 多库位库存、预留、释放、缺货策略 | Inventory、Stock Location | 下架商品拦截、最后一件争抢保护、库存告警 |
| **购物车与结账** | 游客/会员购物车、地址、运费选择、优惠码、支付会话 | Cart | 结账前的统一复核（价格、库存、销售方式），统一错误码 |
| **收款** | 授权、扣款、退款、Webhook、多服务商 | Payment | PayPal、Airwallex 适配器；按主体校验可用服务商 |
| **税** | 税区、税率、含税价、地址级计算 | Tax | 外部税务适配器（如 Avalara [^medusa-avalara]） |
| **订单** | 下单、状态流转、订单快照、备注、编辑 | Order | 快照扩展字段（语言、销售方式）；订单查询的访问令牌 |
| **物流** | 运费选项、发货、多包裹、运单号 | Fulfillment | 国际物流适配器、物流跟踪同步、多库位路由、一件代发拆单 |
| **售后** | 退货、换货、补发、退款 | Order（return / exchange / claim） | 买家自助退货申请页（基于官方 `examples/returns-storefront` 裁剪）；退货原因与政策配置 |
| **账号** | 注册、登录、找回密码、地址簿、订单历史、第三方登录 | Customer、Auth | 游客订单绑定账号；登录限流；Google 等第三方登录适配 |
| **营销** | 优惠码、满减、自动促销、活动 | Promotion | 候补名单与到货通知（`waitlist`，基于 `intuio-io/medusa-v2-restock-notification` 改造接入发件箱） |
| **询价** | 询价商品、咨询内容生成、渠道跳转 | — | `inquiry` 销售方式（基于官方 `b2b-starter-medusa` 的 Quote 模块裁剪）；咨询渠道适配（邮件、WhatsApp、微信等）；线索记录与后台页 |
| **通知** | 订单确认、发货、退款、找回密码、到货通知 | Notification | 邮件服务适配；按租户和语言管理模板 |
| **客服** | 在线会话、工单、查看买家订单 | — | Chatwoot 适配：网页挂件、买家身份同步、会话内订单面板 |
| **合规** | Cookie 同意、隐私政策、数据导出与删除 | — | 数据导出与账号删除工作流；同意记录 |
| **后台** | 运营管理界面、权限 | Admin、User、API Key | 平台插件的后台页面与小组件 |

---

## 5. 领域模型扩展

在 Medusa 的数据模型上，平台加这些扩展。优先用 metadata 加统一的读写校验；需要查询、索引或关联的字段，就做成自定义模块，再通过模块关联挂到原生实体上。

| 实体 | 扩展字段 / 关联 | 用途 |
| --- | --- | --- |
| 品类 | 官方 `@medusajs/translation` 多语言、`default_sales_mode`、`cover_image`、`rank` | 多语言展示由官方 Translation 模块承载；扩展品类默认销售方式 |
| 商品 | 官方 `@medusajs/translation` 多语言、`sales_mode`（留空时继承品类）、`external_ref` | 销售方式覆盖；`external_ref` 关联客户独立站的内容实体 ID |
| 规格 | `hs_code`、`origin_country`、`material`、`customs_value`、`weight`、尺寸 | 报关、运费计算、面单 |
| 订单 | `locale`、`sales_mode_snapshot`、`channel_ref` | 按买家语言发通知；保留下单时的销售方式 |
| 库位 | `mode`（直发 / 海外仓 / 代发 / 高价专线）、`serves`（服务的市场）、`provider` | 物流路由 |
| 询价线索（独立模块 `inquiry`） | 商品、规格、渠道、买家联系方式、语言、状态（新建 / 跟进中 / 已成交 / 已关闭）、备注 | 基于官方 `b2b-starter-medusa` Quote 模块裁剪；首版即建表，后台可查询、筛选、跟进，与商品、客户做模块关联 |
| 候补登记（独立模块 `waitlist`） | 商品、规格、邮箱、语言、来源、通知状态、通知时间 | 基于社区 `intuio-io/medusa-v2-restock-notification` 改造；首版即建表，库存从 0 变为可售时由事件订阅写入发件箱触发到货通知 |

**销售方式**统一为四种：`online_purchase`、`inquiry`、`waitlist`、`showcase_only`。

---

## 6. 核心流程

### 6.1 下单与支付

```
加购 → 购物车（服务端签名 Cookie）
  → 填地址 → 选市场对应的运费选项 → 计算税
  → 结账复核：价格 / 库存 / 销售方式 / 下架（失败返回统一错误码）
  → 创建支付会话（按区域可用的服务商）
  → 买家在服务商页面或组件内付款（平台不经手卡号）
  → 服务商回调 → 验签 → 核对订单号、金额、币种 → 完成购物车并生成订单
  → 订单快照 → 预留库存转扣减 → 发确认邮件 → 返回带访问令牌的订单页
```

- 支付状态只由验签后的回调或主动查单驱动，跳转回来的页面参数不作为依据。
- 回调幂等：同一事件重复到达，不会重复下单，也不会重复扣库存。
- 支付超时或失败时释放预留的库存。

### 6.2 发货

```
订单已支付 → 按 routing 规则选库位（市场 × 库存 × 金额阈值）
  → 一单可拆成多个包裹，代发库位单独成单
  → 物流适配器：下单 / 取面单 / 回填运单号（手动模式下由后台录入）
  → 跟踪适配器定时或靠回调同步轨迹 → 状态变化时通知买家
```

### 6.3 售后

买家提交退货申请（选商品和原因）→ 后台审核 → 生成退货单和退货运单 → 收货入库 → 通过原支付渠道退款 → 通知买家。换货和补发走 Medusa 的 exchange 和 claim 流程。

### 6.4 询价

询价商品的详情页 → 接入层按配置生成咨询内容（商品名、规格、链接、语言）→ 写入一条询价线索 → 跳转到配置的渠道。询价商品不进购物车。后台在线索列表里跟进状态。

### 6.5 海外账号与宿主身份桥接

- **游客优先与跨设备查单**：游客免注册即可下单，本机通过 HMAC 签名访问令牌查单；跨设备或清除 Cookie 后支持“订单号 + Email 6 位一次性验证码（OTP）”核验查单与退货。
- **免密 OTP 与海外主流社交登录**：支持 **Email 6 位验证码（Email OTP）免密登录**（复用邮件通道，零短信成本）、邮箱密码、**Google** 与 **Sign in with Apple**（租户在 `auth.methods` 中按需启用）；订单确认页支持付款后一键验证激活账号。
- **已验证邮箱自动合并与防越权护栏**：只有经过 Email OTP / 验证链接或权威 OAuth（Google / Apple 已验证邮箱）确认邮箱所有权后，才自动关联同一 `Customer` 并归集同邮箱历史游客订单，防止恶意冒用他人邮箱查看历史订单地址。
- **结账地址与营销合规**：支持账单地址与收货地址独立填写（满足欧美信用卡 AVS 校验）；营销邮件订阅 `marketing_opt_in` 显式勾选（欧盟/英/加默认不勾选）并记录同意时间。
- **宿主独立站 SSO 信任桥接**：`storefront-sdk` 支持可选 `resolveHostUser(req)` 钩子；若宿主站已有登录系统，直接将已验证的 `{ email, externalUserId }` 静默映射为商城客户，买家无需二次登录。
- 登录、注册、发 OTP、找回密码均强制速率限制；会话通过同源 `HttpOnly` Cookie 托管。

---

## 7. 接入层接口（storefront-sdk）

在客户独立站服务端挂载后（默认前缀 `/api/commerce`，可配置），对浏览器开放下面这些同源接口：

| 接口 | 说明 |
| --- | --- |
| `GET /api/commerce/catalog/categories`、`/categories/:handle`、`/products`、`/products/:handle` | 按语言（`@medusajs/translation`）和市场整理好的目录、列表与详情数据，预先计算出销售方式、库存三态和可用操作 |
| `GET/POST/PATCH/DELETE /api/commerce/cart/*` | 购物车增删改与优惠码核销 |
| `POST /api/commerce/checkout/address`、`/shipping`、`/payment-session`、`/complete` | 结账的各个步骤 |
| `GET /api/commerce/orders/:id` | 订单详情，校验访问令牌或登录身份 |
| `/api/commerce/account/*` | 免密 Email OTP 登录、密码注册/登录/找回、Google/Apple 登录、宿主 SSO 桥接、地址簿、订单历史、已验证同邮箱游客订单自动认领、数据导出与注销 |
| `POST /api/commerce/returns` | 买家提交退货申请 |
| `POST /api/commerce/waitlist`、`POST /api/commerce/inquiry` | 候补登记、询价记录 |
| （无）回调 | 支付和物流回调是服务端到服务端，发到 Medusa 上的平台回调路由 `/hooks/platform/{provider}`，不经过接入层，也不用 Medusa 内置的支付回调路由（见幂等设计 14.5） |
| `GET /api/commerce/market` | 根据访客选择或 IP 确定市场、币种、语言 |

**SDK 形态**：采用 **Web Standard Fetch（`Request -> Response`）** 框架无关核心，开箱附带 **Next.js App Router**、**标准 Fetch 框架（Astro / Remix / SvelteKit / Hono）** 及 **Node 原生 `node:http` / Express** 一行式桥接适配器，任何技术栈独立站均可在 15 行代码内挂载。

**统一错误码**：`INSUFFICIENT_INVENTORY`、`PRODUCT_UNAVAILABLE`、`VARIANT_NOT_FOUND`、`PRICE_CHANGED`、`SHIPPING_UNAVAILABLE`、`PAYMENT_FAILED`、`PAYMENT_PROVIDER_UNAVAILABLE`、`PAYMENT_RECEIVED_ORDER_PENDING`、`IDEMPOTENCY_KEY_REQUIRED`、`IDEMPOTENCY_CONFLICT`、`REQUEST_IN_PROGRESS`、`AUTH_REQUIRED`、`RATE_LIMITED`、`BACKEND_UNAVAILABLE`。前端只按错误码选择要展示的文案。

---

## 8. 适配器架构

### 8.1 规范

- 每个适配器都实现 Medusa 对应的 Provider 接口：支付、物流、通知、税、认证。客服、物流跟踪、询价这几类没有 Medusa 接口，由平台定义接口，通过事件订阅接入。
- 配置全部来自环境变量和租户配置，代码里不出现任何租户的名称。
- 回调必须验签，并核对订单号、金额、币种。
- 所有写操作都要幂等，具体场景和机制见第 13 节；适配器要在能力声明里写明服务商是否支持幂等键、是否有查询接口。
- 每个适配器都附带沙箱环境下的自动验收脚本，平台的 CI 会跑。
- 适配器要声明自己的能力，比如是否支持部分退款、是否支持多包裹、支持哪些国家，开通校验会读这些声明。

### 8.2 首批适配器

| 类别 | 适配器 | 来源 | 适用场景 |
| --- | --- | --- | --- |
| 收款 | Stripe | 官方，默认安装 [^medusa-stripe] | 主体在香港、美国、欧洲等支持地区（开启 `automaticPaymentMethods: true` 动态透出卡、Apple/Google Pay、Klarna、iDEAL 等） |
| 收款 | PayPal | 社区成熟 v2 插件（`@alphabite/medusa-paypal` 等）[^medusa-int]，有官方示例 [^medusa-paypal] | 所有主体通用，纯大陆主体的默认保底方案 |
| 收款 | Airwallex | **自研** | 香港及海外主体的信用卡收款、Apple/Google Pay 与 160+ 多币种本地支付 [^awx]（注：纯大陆主体不支持独立站在线收单） |
| 收款 | 大陆直签收单（Oceanpayment / Asiabill / 连连，按需） | **按需自研** | 纯中国大陆主体（无香港公司）的独立站信用卡直刷方案 |
| 税 | 内置税率表 | Medusa | 起步阶段，或税区简单的租户 |
| 税 | Avalara | 官方教程 [^medusa-avalara] | 美国多州、地址级税率 |
| 物流 | 手动发货 | 内置 [^medusa-ful] | 所有租户的兜底方式 |
| 物流 | 4PX / 云途 | **自研** | 国内直发的跨境小包 [^4px] |
| 物流 | ShipStation | 官方教程 [^medusa-ss] | 海外仓、欧美商业快递 |
| 物流 | 海外仓 WMS | **自研**（按仓库接口） | 第三方海外仓 |
| 物流 | 代发供应商 | **自研**（邮件或供应商门户） | 一件代发 |
| 跟踪 | 物流跟踪聚合（如 AfterShip） | **自研**同步 | 多承运商的轨迹，支持 4PX 等 [^aftership] |
| 通知 | Resend / SendGrid | SendGrid 有官方插件 [^medusa-sendgrid]；Resend 自研 | 交易邮件 |
| 客服 | Chatwoot | **自研**对接；Chatwoot 社区版为 MIT 开源 [^chatwoot] | 在线会话、工单、订单面板 |
| 询价 | 邮件 / WhatsApp / 微信 | **自研** | 询价渠道 |

上表的第三方插件，接入前要逐个核对是否兼容当前的 Medusa 版本。

---

## 9. 租户配置与场景适配

### 9.1 tenant.config.ts

每个租户一份配置，开通脚本和运行时都只认这一份。下面的示例是：香港主体，卖美国、欧盟、英国，国内直发和美国仓混合发货。

```ts
export default defineTenant({
  id: "brand-x",
  entity: { country: "HK" },                 // 收款主体所在地，决定能用哪些收款服务（CN 主体仅允许 paypal 或大陆直签通道）
  locales: ["en", "zh"],                     // 站点语言，驱动官方 @medusajs/translation 模块
  markets: [                                 // 每个市场对应一个 Medusa Region
    { id: "us", currency: "usd", countries: ["us"], tax: { inclusive: false, provider: "system" } },
    { id: "eu", currency: "eur", countries: ["de", "fr", "it", "es", "nl"], tax: { inclusive: true, provider: "system" } },
    { id: "uk", currency: "gbp", countries: ["gb"], tax: { inclusive: true, provider: "system" } },
  ],
  payments: ["stripe", "paypal", "airwallex"], // 校验 entity：CN 主体配 stripe 或 airwallex 在线收单均会被拒绝
  fulfillment: {
    locations: [                             // 每个发货点对应一个 Stock Location
      { id: "cn-sz", mode: "domestic_direct", provider: "4px", serves: ["us", "eu", "uk"] },
      { id: "us-nj", mode: "overseas_warehouse", provider: "shipstation", serves: ["us"] },
    ],
    routing: "nearest_in_stock",             // 优先用有库存且最近的发货点，没有就回落到国内直发
    highValue: { threshold: 1000, currency: "usd", provider: "express_insured" },
  },
  tracking: "aftership",
  salesModes: ["online_purchase", "inquiry", "waitlist", "showcase_only"],
  inquiryChannels: ["email", "whatsapp"],
  auth: { methods: ["emailpass", "google"] },
  notification: { provider: "resend", templates: "./templates/email" },
  support: { provider: "chatwoot" },
  compliance: { cookieConsent: true, dataExport: true },
})
```

**开通校验**（不通过就停止开通，并说明原因）：
- 主体所在地和收款服务是否兼容；
- 每个市场至少有一种可用的收款方式，并且至少有一个发货点服务它；
- 每个市场的币种和含税口径都已设置；
- 启用的销售方式都有对应能力，比如开了 `inquiry` 就必须配置询价渠道；
- 所选适配器的能力声明能覆盖所需功能。

### 9.2 场景适配矩阵

**按收款主体所在地**

| 主体所在地 | 可用的收款服务 |
| --- | --- |
| 中国大陆 | PayPal；按需扩展大陆直签跨境收单（Oceanpayment / Asiabill / 连连等；Stripe 与 Airwallex 独立站在线收单均不支持纯大陆主体 [^stripe-cn]） |
| 中国香港及亚太（SG/AU 等） | Stripe、PayPal、Airwallex |
| 美国、欧盟、英国等 | Stripe、PayPal、Airwallex（可选） |

**按目标市场**

| 市场 | 币种 | 价格口径 | 税 |
| --- | --- | --- | --- |
| 美国 | USD | 不含税，结账时加税 | 内置税率表或 Avalara |
| 欧盟 | EUR | 含税展示 | 按国家设置 VAT |
| 英国 | GBP | 含税展示 | 单独设置 VAT |
| 加拿大、澳洲 | CAD、AUD | 按当地习惯 | 各自建税区 |
| 港澳台、东南亚、日本 | HKD、SGD、JPY 等 | 按当地习惯 | 各自建税区；JPY 没有小数位，金额处理要覆盖到 |
| 其他国家 | USD 兜底 | 不含税 | International 区域，结账时说明关税由买家承担 |

欧盟和英国的低价值进口件税务规则，以及各地本地支付方式的覆盖范围，要在实现时按最新规定和服务商文档核实。

**按发货方式**

| 发货方式 | 适配器 | 需要的核心能力 |
| --- | --- | --- |
| 国内直发 | 手动 + 跟踪 → 4PX / 云途 | 报关字段、跨境面单 |
| 海外仓 | ShipStation / WMS | 库位库存同步、仓库回传运单号 |
| 一件代发 | 代发供应商 | 按库位拆单、供应商回填运单号 |
| 高价单件 | 商业快递（经 ShipStation 等） | 保价、签收、按金额阈值切换 |
| 混合 | 多个库位 + `routing` | 按市场和库存路由、一单多包裹 |

**新增一种情况的做法**：先看能不能只改配置解决；不能的话，按 8.1 的规范写一个新适配器，把它加进矩阵和开通校验。已有租户不受影响。

---

## 10. 后台扩展

利用 Medusa Admin 的小组件和自定义页面：

- **商品和品类**：多语言直接复用官方 `@medusajs/translation` 模块内置的后台表格化翻译界面；平台小组件负责结构化编辑销售方式、外部关联与报关字段，替代手填 metadata 的 key 和 value。
- **订单**：发货路由结果、包裹和物流轨迹、询价线索、客服会话入口。
- **售后**：退货申请审核。
- **营销**：候补名单和到货通知的发送。
- **配置概览**：只读显示当前租户启用了哪些适配器和市场，以及校验结果。

---

## 11. 仓库与包结构

```
exportshop/                   平台 Monorepo 根目录（pnpm workspace）
├── packages/
│   ├── commerce-core/        Medusa 插件：领域扩展、工作流、幂等四表与 pg-boss 队列、事件订阅、后台扩展
│   ├── storefront-sdk/       跨框架同源接入层：Web Standard Fetch 核心 + Next.js / Astro / Node HTTP 适配
│   ├── storefront-kit/       零样式污染交易组件库：React 组件 + Headless Hooks + 跨栈 embed 预构建挂载包
│   ├── tenant-config/        defineTenant 类型定义、阻断式校验规则、适配器能力注册表、medusa-config 生成器
│   └── adapters/
│       ├── payment-airwallex/  fulfillment-4px/  fulfillment-wms/  fulfillment-dropship/
│       ├── tracking/  notification-resend/  support-chatwoot/  inquiry-channels/
├── apps/
│   ├── commerce-demo/        通用演示租户 Medusa 实例（配置、全场景演示种子数据、邮件模板）
│   └── demo-storefront/      基于 MIT 开源 medusajs/nextjs-starter-medusa 改造的通用演示站（含实时宿主风格切换器）
├── ai-integration/           面向客户方 AI 助手的自动化对接套件
│   ├── AI-INTEGRATION-PLAYBOOK.md            五步零侵入融合标准手册
│   ├── skills/exportshop-integrate/SKILL.md  可移植 Agent Skill（含契约、令牌映射与代码片段）
│   └── verify-integration.mjs                黑盒自动验收脚本（校验 CSS 零污染、签名 Cookie、幂等与下单）
├── templates/tenant/         新客户租户开通模板：tenant.config.ts、medusa-config.ts、种子模板、邮件模板
├── tools/provision/          读取租户配置 → 强校验 → 自动创建区域、税、库位、运费、渠道与 Publishable Key
└── tests/                    契约测试、适配器沙箱测试、40 场景幂等测试、端到端结账测试
```

`medusa-config.ts` 由 `tenant-config` 按租户配置生成：根据启用的适配器装配 Payment、Fulfillment、Notification、Tax、Auth、Translation 的 providers，租户不手写底层装配。

### 11.1 storefront-kit（零污染融合组件库）

- **组件与 Hooks**：`<CommerceProvider>`、`<ProductAction>`（按 4 种销售方式自动渲染）、`<CartDrawer>`、`<Checkout>`、`<OrderConfirmation>`、`<AccountCenter>`、`<ReturnRequest>`、`<WaitlistForm>`、`<InquiryButton>`，以及供宿主自定义 UI 绑定的 Headless Hooks。
- **只调用 storefront-sdk 的 `/api/commerce/*` 同源接口**，不直接访问 Medusa；内置动作级 UUID `Idempotency-Key` 自动生成与重试复用。
- **零样式污染保障**：严禁包含全局 CSS Reset（如 Tailwind Preflight）；全部样式包裹于 `@layer exportshop` 且带 `.es-*` 前缀，暴露 12 个核心 `--es-*` CSS 变量（字体默认 `inherit` 自动继承宿主站），预构建挂件可选开启 `shadowDom: true`。
- **两种发布形式**：
  - npm 包（ESM + TypeScript 类型定义），供 React / Next.js 独立站直接引入；
  - 跨技术栈预构建挂载包（`@exportshop/storefront-kit/embed`，支持 `data-es-*` 属性声明或 `ExportShop.mount()`），供 Vue、Astro、纯静态 HTML 等非 React 独立站零构建挂载。
- **支付组件**：按租户启用的收款服务动态加载对应组件（Stripe Payment Element、PayPal Smart Buttons、Airwallex Elements），卡号只在服务商组件内录入。

### 11.2 ai-integration（AI 对接套件）

为让客户方的 AI 编程助手在合并商城与现有独立站时“一次做对、零破坏原站视觉”，方案内置标准化的侦察—挂载—令牌映射—触点织入—黑盒自检五步协议与可移植 `SKILL.md`。

---

## 12. 技术安全

- 卡号只在支付服务商的页面或组件里录入，平台不接触。
- 密钥只放在服务端环境变量里，不进仓库，也不下发到浏览器；接入层用 publishable key 访问 Medusa 的 Store API。
- 购物车 ID 和订单访问令牌用 HMAC 签名的 Cookie；Cookie 设置 `HttpOnly`、`Secure`、`SameSite`。
- 所有回调都要验签，并核对订单号、金额、币种，处理过程幂等。
- 登录、注册、找回密码、询价、候补登记都要限流。
- 公开目录数据可以缓存；购物车、订单、账号这些私有数据禁止共用缓存。
- 后台按角色分配权限：商品、订单、售后、营销分开授权。

---

## 13. 幂等与并发

> 原则：可能被重复触发的操作，执行一次和执行多次结果必须相同；可能被同时触发的操作，必须串行化，或由约束拒绝。

### 13.1 重复从哪里来

| 来源 | 例子 |
| --- | --- |
| 用户 | 重复点击、刷新、返回后再提交、多个标签页同时操作 |
| 网络 | 客户端或服务端超时重试；请求实际已成功但响应丢失 |
| 第三方 | 回调"至少一次"投递、重复投递、乱序到达 |
| 平台内部 | 事件总线至少一次投递、工作流步骤重试与补偿、定时任务重叠或多实例同时运行 |
| 运营与脚本 | 后台重复点击、多人同时改同一对象、开通或导入脚本重跑 |

### 13.2 场景清单

**浏览器 → 接入层**

| 编号 | 场景 | 风险 | 处理 |
| --- | --- | --- | --- |
| I-01 | 加购、改数量重复提交 | 数量翻倍 | 写接口强制带 `Idempotency-Key`；改数量用"设置为 N"而不是"加 N" |
| I-02 | 重复点击、刷新"提交订单" | 重复下单 | 按购物车 ID 加锁；购物车已完成就直接返回已有订单。前端禁用按钮只是辅助 |
| I-03 | 重复创建支付会话（刷新、切换支付方式、多标签页） | 一车多笔授权 | 每个购物车每个服务商只保留一个有效会话并复用；切换服务商时先作废旧会话 |
| I-04 | 支付进行中购物车被另一个标签页修改 | 实付金额和订单金额不符 | 进入支付时固定金额快照；回调金额不一致则不下单，走 P-06 |
| I-05 | 重复提交退货申请 | 重复退货、重复退款 | 同一行项目有未完结的退货时返回已有申请；可退数量按已退累计校验 |
| I-06 | 询价重复提交 | 线索重复 | 同一联系方式 + 同一规格在时间窗口内（默认 24 小时，可配置）合并为一条线索 |
| I-07 | 候补重复登记 | 重复通知 | `(规格, 邮箱)` 唯一约束，重复登记直接返回成功 |
| I-08 | 注册重复提交 | 重复账号 | 邮箱唯一约束 |
| I-09 | 找回密码、邮箱验证链接重复点击 | 令牌被重复使用 | 令牌一次性，用过即作废；再次点击返回"已完成" |
| I-10 | 优惠码并发使用 | 超出使用次数 | 在下单事务内原子扣减使用次数，超限拒绝 |
| I-11 | 游客订单重复绑定账号 | 重复关联 | 绑定是"设置归属"，已绑定则不变 |

**支付回调**

| 编号 | 场景 | 风险 | 处理 |
| --- | --- | --- | --- |
| P-01 | 同一事件重复投递 | 重复下单、重复改状态 | `(服务商, 事件 ID)` 唯一入库，先落库再处理 |
| P-02 | 事件乱序（如退款事件比扣款事件先到） | 状态回退 | 支付状态机只前进不后退；前置状态没到时主动查单补齐 |
| P-03 | 回调和买家跳回页面同时到达 | 购物车被并发完成两次 | 两条路径走同一个"完成订单"逻辑，共用购物车锁 |
| P-04 | 回调和定时查单补偿同时进行 | 同上 | 同一把锁 |
| P-05 | 同一购物车出现多笔成功支付（多标签页、换方式重付） | 多扣款 | 第一笔成功的生成订单，其余自动全额退款并记录 |
| P-06 | 已付款但无法下单（库存被抢光、购物车过期、金额不符） | 收了钱不发货 | 进入"已付款待处理"，按配置自动退款或转人工；退款按支付 ID 幂等，只退一次 |
| P-07 | 部分退款、多次退款的回调 | 重复记账 | 按服务商退款 ID 去重；累计退款不得超过实付 |
| P-08 | 拒付、争议事件重复 | 重复记录 | 按争议 ID 去重 |
| P-09 | 回调比订单写入还快 | 找不到对应记录 | 回调先入库再异步处理；找不到就延迟重试，不丢弃 |

**平台 → 第三方**

| 编号 | 场景 | 风险 | 处理 |
| --- | --- | --- | --- |
| O-01 | 创建支付、扣款、取消超时后重试 | 重复扣款 | 带服务商幂等键（如 Stripe 的 `Idempotency-Key`、PayPal 的 `PayPal-Request-Id`），键 = 平台支付记录 ID + 操作类型；不支持幂等键的服务商，重试前先查询 |
| O-02 | 退款超时后重试 | 重复退款 | 先在本地建退款记录（待提交），用它的 ID 作幂等键；超时后先查服务商状态再决定是否重提 |
| O-03 | 物流下单超时后重试 | 重复下单、重复面单费 | 包裹号作客户参考号；重试前按参考号查询，已存在就取回运单号 |
| O-04 | 取消物流单重试 | 报错中断流程 | "已取消"视为成功 |
| O-05 | 物流跟踪重复注册 | 重复订阅 | 按运单号 upsert |
| O-06 | 交易邮件重复发送 | 买家收到多封 | 通知记录 `(事件类型, 实体 ID, 模板, 收件人)` 唯一，已发送不再发 |
| O-07 | 客服联系人和会话同步 | 重复联系人 | 用平台客户 ID 作外部标识 upsert |
| O-08 | 推送订单给代发供应商 | 供应商重复发货 | 推送带包裹号，要求供应商按包裹号去重；平台记录推送状态，重推需人工确认 |

**平台内部**

| 编号 | 场景 | 风险 | 处理 |
| --- | --- | --- | --- |
| N-01 | 事件总线至少一次投递 | 订阅者重复执行 | 每个订阅者自己去重（处理记录或状态判断） |
| N-02 | 工作流步骤重试与补偿 | 副作用重复 | 每个步骤和补偿步骤都幂等；外部调用使用 O 类幂等键 |
| N-03 | 数据库已提交但外部调用没发出，或反过来 | 状态不一致 | 外部副作用写入发件箱表，提交后由后台任务投递，投递本身幂等 |
| N-04 | 定时任务重叠、多实例同时运行 | 重复处理 | 按任务名加 Redis 锁（Medusa `@medusajs/locking-redis` 模块） |
| N-05 | 库存预留、释放重复执行 | 库存漂移 | 预留按行项目唯一；释放只对"已预留"状态生效 |
| N-06 | 支付超时释放库存与支付成功竞态 | 释放了已付款订单的库存 | 释放前检查支付状态，并与完成订单共用购物车锁 |
| N-07 | 库存反复在 0 和可售之间变化 | 到货通知重复发 | 每条候补登记 `pending → notified` 只通知一次 |
| N-08 | 订单快照被再次写入 | 快照被覆盖 | 只在订单创建时写一次，之后只读 |
| N-09 | 开通、种子、导入脚本重跑 | 重复区域、重复商品 | 全部按 handle 或外部 ID upsert；脚本加独占锁（`script:{name}`） |
| N-10 | 数据导出、账号删除重复请求 | 重复执行 | 每个用户同时只允许一个进行中的请求 |

**后台操作**

| 编号 | 场景 | 风险 | 处理 |
| --- | --- | --- | --- |
| A-01 | 重复点击发货、退款、取消 | 重复操作 | 后台写接口同样带幂等键，并按状态机判断是否允许 |
| A-02 | 两名运营同时修改同一订单或商品 | 互相覆盖 | 乐观锁：更新时带版本号，不一致就拒绝并提示刷新 |

### 13.3 统一机制

> 表结构、中间件流程、锁、发件箱、对账等实现细节见 [idempotency-design.md](idempotency-design.md)。

1. **幂等键来源**：浏览器请求由前端为每次用户动作生成 UUID，放在 `Idempotency-Key` 头，接入层对写接口强制要求（缺失返回 `IDEMPOTENCY_KEY_REQUIRED`）；对外调用由"平台记录 ID + 操作类型"派生，重试时不变；回调用服务商的事件 ID。
2. **幂等记录表** `idempotency_record`：`scope`、`key`、`request_hash`、`status`（处理中 / 完成 / 失败）、`response`、`expires_at`。同键同请求返回首次结果；同键不同请求体返回 `IDEMPOTENCY_CONFLICT`；仍在处理中返回 `REQUEST_IN_PROGRESS`。保留时间不短于对应服务商的回调重试窗口。
3. **业务锁**：按购物车、订单、支付、库存规格加锁，锁有超时；获取锁的顺序固定，避免死锁。
4. **单调状态机**：支付、订单、发货、退货、退款、候补通知都定义状态和允许的迁移，只能前进。
5. **唯一约束**：数据库层兜底，应用层去重失效时仍能拒绝重复。
6. **先查后建**：第三方不支持幂等键时，用平台参考号查询后再决定是否创建。
7. **发件箱**：外部副作用与数据库提交解耦，保证"提交了就一定会发出"。
8. **对账任务**：每日与收款、物流服务对账，发现多扣、漏单、漏退时告警。

Medusa 自带的购物车完成流程对并发完成已有保护，具体行为要在 2.23 源码里确认；接入层仍按上面的规则再做一层，不只依赖它。

### 13.4 做不到完全保证的情况

- 第三方既不支持幂等键、也没有查询接口：只能靠对账发现、人工处理。适配器能力声明里必须标出来，开通校验给出警告。
- 邮件做不到"恰好一次"：采用"至少一次 + 去重"，极少数情况下仍可能重复。
- 买家在服务商那边重复付款（如两个标签页都付了）：无法事前阻止，只能按 P-05 事后自动退款。

---

## 14. 质量保障

| 层级 | 内容 |
| --- | --- |
| 契约测试 | storefront-sdk 的 `/api/commerce/*` 接口返回结构和 14 类错误码；目录数据契约 |
| 融合与样式隔离测试 | `verify-integration.mjs` 扫描 CSS 产物零全局污染、校验跨风格主题切换及宿主独立站黑盒挂载 |
| 适配器测试 | 每个适配器在沙箱里跑通：支付、退款、回调重放、下物流单、取消 |
| 场景与演示站端到端测试 | 在 `apps/demo-storefront` 及典型主体×市场×发货虚构租户上自动开通并跑通端到端结账 |
| 幂等测试 | 覆盖第 13 节全部 40 个场景：回调重放与乱序、并发双击提交、多标签页支付、"第三方已成功但响应超时"故障注入、定时任务重叠、脚本重跑 |

---

## 15. 交付阶段

| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| **Phase 1 底座与核心接入** | 初始化 pnpm Monorepo；实现 `tenant-config` + `tools/provision`；实现 `commerce-core` 基础扩展（`@medusajs/translation`、销售方式、订单快照、幂等四表与 `pg-boss` 收发件箱）；实现跨框架 `storefront-sdk` | 一键校验并初始化演示租户数据库；接口契约与请求幂等自动化测试全部通过 |
| **Phase 2 支付闭环与开源演示站** | 接入 Stripe（`automaticPaymentMethods`）、PayPal、内置税率表、多语言邮件；实现 `/hooks/platform/{provider}` 与 `completeCartOnce`；实现零污染 `storefront-kit` 核心组件，并基于 `medusajs/nextjs-starter-medusa` 改造落地 `apps/demo-storefront`（含 4 种销售方式种子与 3 套实时宿主主题切换） | 美/欧双市场跑通下单、支付、退款全闭环；3 套风格切换零样式冲突；核心并发与回调幂等测试通过 |
| **Phase 3 AI 对接套件与跨栈挂件** | 打包 `@exportshop/storefront-kit/embed` 跨栈挂载脚本；编写 `ai-integration/AI-INTEGRATION-PLAYBOOK.md`、可移植 `SKILL.md` 与 `verify-integration.mjs`；用异构静态品牌站示例验证 AI 融合流程 | 异构示例站挂载后原站 0 像素样式污染，`verify:integration` 自检全绿 |
| **Phase 4 物流、账号、售后与后台** | 报关字段与 Admin 结构化 Widget；多库位路由、拆单与代发；ShipStation + AfterShip；账号中心、Google 登录与游客绑单；基于 `returns-storefront` 落地自助退货与审核退款 | 多仓路由拆单、轨迹通知、游客认领订单、自助退货至退款端到端通过 |
| **Phase 5 询价、候补、客服、合规与对账** | 落地 `inquiry` 与 `waitlist` 独立模块及后台页；对接 Chatwoot 挂件与会话订单面板；集成 `orestbida/cookieconsent`、数据导出与注销；上线每日对账任务 | 客服侧边栏查单、询价防重跟进、补货候补通知、对账差异告警全部通过验收 |
| **Phase 6 自研适配器与多租户矩阵** | 自研 Airwallex、4PX / 云途、海外仓 WMS 及按需大陆直签收单适配器；准备香港混合仓、欧美本地仓、大陆直发 3 套标准租户模板 | 全部适配器沙箱测试通过；3 套租户仅靠配置文件与种子数据零代码开通并跑通端到端测试 |

---

## 16. 技术风险

| 风险 | 应对 |
| --- | --- |
| 第三方插件和 Medusa 版本不兼容 | 选型时核对兼容版本；关键适配器自己开发，并附带测试；平台锁定 Medusa 版本，统一升级 |
| 组件并入客户独立站时造成样式冲突 | 严禁打包全局 CSS Reset，强制使用 `@layer exportshop` + `.es-*` 前缀 + `--es-*` 变量（极端场景支持 Shadow DOM），并由 `verify-integration.mjs` 自动检测 |
| metadata 字段缺少约束，数据不一致 | 读写都经过 commerce-core 的校验；需要查询的字段改用自定义模块 |
| 多个适配器组合后出现边界问题 | 用能力声明加开通校验来限制组合；场景测试覆盖典型组合 |
| 多币种金额精度问题 | 统一按主币单位存储，严格按 ISO 币种的小数位（如 JPY 零小数位）处理与格式化 |

---

## 17. 已定技术选项

| 编号 | 决定 | 影响 |
| --- | --- | --- |
| T-01 | `storefront-sdk` 采用 **Web Standard Fetch 核心** | 开箱同时提供 Next.js App Router、Astro/Fetch 及 Node 原生 HTTP/Express 适配，统一挂载 `/api/commerce/*`（见第 7 节） |
| T-02 | `storefront-kit` 采用 **零全局污染 React 组件 + 跨栈 embed 包** | `@layer exportshop` + `--es-*` 变量自动继承宿主风格，兼顾 React 站点与非 React / 静态站（见 11.1） |
| T-03 | 询价线索、候补名单 **首版即做成独立模块** | 有自己的数据表、后台页面和模块关联（见第 5 节） |
| T-04 | 商品与品类多语言采用官方 **`@medusajs/translation`** 模块 | 开启 `translation: true` 并复用其内置后台表格化翻译界面，不在 metadata 中手存 `title_<lang>` |
| T-05 | `inquiry`、`waitlist`、自助退货 **基于现成开源样板裁剪** | 分别基于 `medusajs/b2b-starter-medusa`（Quote）、`intuio-io/medusa-v2-restock-notification`、`medusajs/examples`（`returns-storefront`）改造 |
| T-06 | 收件箱与发件箱异步重试引入 **`pg-boss`** | 基于租户现有 PostgreSQL 承载并发抢占、指数退避、超时任务回收与死信流转，不手写 SQL 轮询调度器（见 `idempotency-design.md`） |
| T-07 | **彻底不依赖历史半成品代码**，基于 `medusajs/nextjs-starter-medusa` 改造通用演示站并内置 **AI 对接套件** | 保持平台 100% 纯净通用，提供 `apps/demo-storefront` 测试/演示站与 `ai-integration/` 自动化融合规范 |

---

[^stripe-cn]: [Does Stripe Work in China?（21cloudbox）](https://www.21cloudbox.com/support/stripe-china.html)
[^medusa-stripe]: [Medusa Stripe Module Provider](https://docs.medusajs.com/resources/commerce-modules/payment/payment-provider/stripe)
[^medusa-int]: [Medusa Integrations](https://medusajs.com/integrations)
[^medusa-paypal]: [Medusa PayPal 集成示例](https://github.com/medusajs/examples/blob/main/paypal-integration/README.md)
[^awx]: [Airwallex Payments 开通说明](https://help.airwallex.com/hc/en-gb/articles/900006304303-How-do-I-get-access-to-Airwallex-s-Payments-product)
[^medusa-avalara]: [Medusa Avalara 集成](https://docs.medusajs.com/resources/integrations/guides/avalara)
[^medusa-ful]: [Medusa Fulfillment Provider](https://docs.medusajs.com/resources/commerce-modules/fulfillment/fulfillment-provider)
[^4px]: [4PX 发货指南](https://www.sendfromchina.com/NewsCenter/4px-shipping-guide.html)
[^medusa-ss]: [Medusa ShipStation 集成](https://docs.medusajs.com/resources/integrations/guides/shipstation)
[^aftership]: [AfterShip 4PX Tracking API](https://www.aftership.com/carriers/4px/api)
[^medusa-sendgrid]: [Medusa SendGrid 通知模块](https://docs.medusajs.com/resources/infrastructure-modules/notification/sendgrid)
[^chatwoot]: [Chatwoot Community Edition](https://www.chatwoot.com/community)

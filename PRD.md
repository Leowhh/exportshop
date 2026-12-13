# 海外独立站商城接入解决方案 · 产品需求文档（PRD）

| 文档属性 | 内容 |
| --- | --- |
| **产品名称** | 海外独立站通用商城接入底座与 AI 融合套件（ExportShop Commerce Platform） |
| **文档版本** | v2.1（补齐海外免密 OTP / Apple 登录 / AVS 账单地址 / 宿主单点桥接版） |
| **更新日期** | 2026-12-13 |
| **配套技术文档** | [commerce-platform-architecture.md](commerce-platform-architecture.md)、[idempotency-design.md](idempotency-design.md) |
| **核心技术栈** | 后端引擎 Medusa v2（`2.23.2`）+ PostgreSQL 16 + Redis 7 + `pg-boss`；接入层 Web Standard Fetch SDK；前端组件 React + CSS 变量层隔离；通用演示站基于 MIT 开源 `medusajs/nextjs-starter-medusa` 改造 |

---

## 1. 产品背景、定位与核心价值

### 1.1 背景与行业痛点
大量出海品牌已拥有重金打造的品牌独立站（技术栈涵盖 Next.js、React、Astro、Vue、Webflow 导出静态站等），具备独特的视觉设计、动效与品牌叙事。当这些独立站需要接入完整的海外电商交易能力时，普遍面临四大痛点：
1. **现有开源商城“整站绑架”，合并即毁掉原站风格**：主流开源商城多为前后端强耦合整站，带有侵入式的全局样式重置（如全局 Tailwind Preflight）、固定路由与死板模板，合并进现有独立站极易污染原站排版与视觉调性。
2. **人工对接周期长，缺少面向 AI 编程助手的标准化对接协议**：不同客户独立站代码结构各异，传统人工对接需要反复阅读文档、手写胶水代码；若缺乏结构化的 **AI 对接说明书与可移植 Skill**，对方的 AI 助手在合并代码时容易破坏宿主站样式或漏接安全边界。
3. **跨境主体、市场税制与履约组合高度碎片化**：不同品牌的签约主体（香港、欧美、中国大陆等）、目标市场（美价外税、欧英含税 VAT、日元零小数位等）、履约模式（国内直发、海外仓、一件代发、高价专线）以及非标销售形态（直购、高定询价、限量候补、纯展品）差异巨大。
4. **跨境支付与异步回调资损风险高**：多标签页并发、弱网重试、第三方 Webhook 重复/乱序投递，缺乏金融级幂等与对账机制极易造成重复扣款、超卖或收钱漏单。

### 1.2 产品定位与交付目标
打造一套**“零历史包袱、不挑宿主技术栈、零样式污染、AI 友好可自动融合”的海外独立站商城接入完整解决方案**，对外包含四大核心交付物：
1. **配置驱动的多租户跨境商城后端底座（`commerce-core` + `tenant-config` + `adapters` + `tools/provision`）**：同一套代码服务任意品牌租户（单租户独立实例与独立数据库物理隔离），新客户接入仅需编写一份声明式 `tenant.config.ts` 与种子数据，零核心代码分叉。
2. **跨框架同源安全接入层与零污染前端交易组件（`storefront-sdk` + `storefront-kit`）**：一行代码挂载至宿主独立站 `/api/commerce/*` 同源路由；前端组件支持 CSS 变量自动继承宿主站风格，同时提供 React 组件、无样式 Hooks 与非 React 静态站预构建 `embed` 挂件。
3. **AI 自动化对接套件（`ai-integration/`）**：提供结构化的 **`AI-INTEGRATION-PLAYBOOK.md`** 与可移植 **`SKILL.md`**，让客户方的 AI 编程助手（Cursor、Claude Code、Antigravity、Trae、Codex 等）拿到方案后，可按标准五步协议将商城无缝织入现有独立站且 **0 像素破坏原站风格**。
4. **基于成熟开源前端改造的通用演示与测试商城（`apps/demo-storefront`）**：基于 MIT 开源的 **`medusajs/nextjs-starter-medusa`** 深度改造，预置全球精品品牌全场景种子数据（4 种销售方式 + 多市场币种）与**实时宿主风格切换器**，兼具完整自动化测试靶场与对外商业演示双重用途。

### 1.3 产品边界（Scope）

| 维度 | 解决方案提供（In-Scope） | 解决方案不提供（Out-of-Scope） |
| --- | --- | --- |
| **电商核心域** | 商品目录、官方多语言翻译、多币种定价、多库位库存、购物车、结账复核、全球收款、税务、订单快照、跨境物流与拆单路由、自助售后退换、买家账号、促销与缺货候补、高定询价线索、多语言邮件通知、Chatwoot 客服集成、隐私合规 | 客户已有独立站的品牌故事、营销落地页、博客/作品集 CMS（保留在客户独立站内，通过 `handle` 或 `external_ref` 与商城商品解耦关联） |
| **前端与融合套件** | `/api/commerce/*` 同源接入层 SDK（适配 Next.js / Astro / Express / Node HTTP 等）；零全局污染的 `storefront-kit` 组件库与预构建挂件；**AI 对接说明书、可移植 Skill 与自动化融合自检脚本**；通用开源改造演示站 `demo-storefront` | 客户独立站自身的非交易页面定制视觉开发 |
| **运维与可靠性** | 40 场景全链路幂等、分布式锁、基于 `pg-boss` 的收发件箱、每日自动对账与告警、Medusa Admin 运营后台扩展、一键租户开通校验工具 | 第三方支付/物流商户号的资质代办与线下签约 |

---

## 2. 目标用户与使用场景

| 角色 | 核心诉求 | 核心交付触点 |
| --- | --- | --- |
| **客户方开发者及其 AI 助手**<br>（Host Site Dev & AI Agent） | 拿到方案后，让 AI 按规范快速把购物车、商品购买/询价/候补、结账与订单中心并入现有独立站，不冲突路由、不污染原有 CSS 风格，并能自动跑通自检 | `ai-integration/AI-INTEGRATION-PLAYBOOK.md`、`skills/exportshop-integrate/SKILL.md`、`@exportshop/storefront-sdk`、`@exportshop/storefront-kit`、`verify:integration` |
| **海外终端买家**<br>（Global Shopper） | 在品牌官网一致的视觉体验下，按所在国家看本地语言与币种（含税/价外税透明），使用国际卡、Apple/Google Pay、PayPal、Klarna 或本地支付顺畅付款，免注册也能查单与退货 | 融入品牌站的交易组件（购物袋抽屉、结账、订单详情、账号中心、退货申请、询价按钮、候补表单）、多语言邮件、客服挂件 |
| **品牌租户运营与客服**<br>（Merchant Operator） | 表格化编辑多语言商品、可视化配置销售方式与报关信息、查看智能路由拆单与物流轨迹、跟进高定询价线索、审核退货与异常订单 | Medusa Admin 后台扩展页面、Chatwoot 客服工作台（内嵌买家订单面板） |
| **平台交付与研发团队**<br>（Platform Team） | 用通用演示站直观向潜在客户演示跨风格融合与全套跨境流程；新签客户只写 `tenant.config.ts` 一键校验开通；用自动化测试保障零资损 | `apps/demo-storefront`（含实时主题风格切换）、`tenant.config.ts`、`tools/provision`、40 场景幂等测试套件 |

---

## 3. 独立站无缝融合架构与 AI 对接需求（核心特色）

### 3.1 零样式污染与视觉自适应规范（Style-Agnostic Fusion）
为确保商城组件并入任意独立站后**不影响原站一分一毫的视觉风格**，`@exportshop/storefront-kit` 必须遵守以下硬性工程约束：
1. **严禁全局 CSS Reset**：组件库产物中严禁打包 Tailwind Preflight 或任何针对 `html`、`body`、`*`、`button`、`a` 等标签的全局重置样式。
2. **CSS 级联层与作用域双重隔离**：所有内置样式统一包裹在 `@layer exportshop` 中且类名统一加 `.es-*` 前缀（对样式完全不可控的极端传统老站，预构建挂件额外支持 `shadowDom: true` 模式彻底物理隔离样式）。
3. **宿主风格自动继承与精简语义令牌（`--es-*`）**：
   - 默认情况下，字体族（`--es-font-sans`、`--es-font-heading`）直接设为 `inherit`，自动沿用宿主独立站当前字体。
   - 仅暴露 **12 个核心语义化 CSS 变量**（背景色 `--es-bg`、卡片表面色 `--es-surface`、主文字色 `--es-fg`、次要文字色 `--es-muted`、品牌主操作色 `--es-primary`、主按钮文字色 `--es-primary-fg`、边框色 `--es-border`、危险/错误色 `--es-danger`、圆角 `--es-radius-sm/md/lg`、弹层阴影 `--es-shadow`），并原生支持亮色/暗色宿主主题映射。
4. **三种渐进式融合粒度（供不同独立站按需选择）**：
   - **模式 A（Headless Hooks 纯逻辑融合）**：宿主站已有现成购买按钮与卡片 UI，仅调用 `useCart()`、`useProductAction()`、`useCheckout()` 绑定数据与动作，原站 UI 100% 不变。
   - **模式 B（React 主题化组件嵌入）**：React / Next.js 独立站在现有 Header 挂载 `<CartDrawer />`，在商品页放入 `<ProductAction />`，在宿主站自己的 Layout（共用原站 Header/Footer）下挂载 `<Checkout />`、`<OrderConfirmation />`、`<AccountCenter />`。
   - **模式 C（跨技术栈 Script / HTML 属性挂载）**：Vue、Astro、纯静态 HTML 等非 React 独立站引入 `@exportshop/storefront-kit/embed`，通过 `<div data-es-product="watch-01"></div>`、`<button data-es-cart-toggle></button>` 或 `ExportShop.mount(...)` 零构建接入完整交易闭环。

### 3.2 跨框架同源接入层规范（`@exportshop/storefront-sdk`）
1. **路由命名空间防冲突**：所有对客同源 API 默认统一挂载于 **`/api/commerce/*`** 前缀下（前缀支持自定义），彻底避免与客户独立站原有的 `/api/*` 接口冲突。
2. **Web Standard Fetch 核心 + 多框架一行桥接**：
   - 核心处理器签名为标准 `(request: Request) => Promise<Response>`；
   - 开箱内置 **Next.js App Router**（`createNextRouteHandlers`）、**Node 原生 `node:http` / Express**（`createNodeHttpHandler`）、**标准 Fetch 框架（Astro / Remix / SvelteKit / Hono）** 三类零配置适配器，任何宿主服务端均可在 15 行代码内完成挂载。
3. **浏览器零直连后端安全边界**：服务端统一托管 `MEDUSA_PUBLISHABLE_KEY`、HMAC-SHA256 签名的 `HttpOnly` 购物车与游客订单访问 Cookie、同源 CSRF Origin 校验、`Idempotency-Key` 强制校验以及 14 类标准错误码整形。

### 3.3 AI 对接套件需求（`ai-integration/`）
方案仓库必须内置专供**客户方 AI 编程助手**读取执行的标准化对接套件，确保对方 AI 无需人工反复纠偏即可一次性完成高质量融合：

| 交付文件 | 核心内容与产品要求 |
| --- | --- |
| **`ai-integration/AI-INTEGRATION-PLAYBOOK.md`** | 面向 AI Agent 编写的确定性五步执行手册：<br>1. **宿主侦察（Recon）**：自动检测宿主框架、包管理器、路由机制、现有服务端入口及提取宿主 CSS / Tailwind 设计变量；<br>2. **同源网关挂载（BFF Wiring）**：按框架复制对应挂载代码至 `/api/commerce/[...path]` 并生成环境变量清单；<br>3. **视觉令牌对齐（Theme Mapping）**：根据提取的宿主站配色、字体、圆角自动生成 `exportshop-theme.css`（严格检查零全局样式覆盖）；<br>4. **交易触点织入（UI Weaving）**：在宿主导航栏接入购物车触发器与 `<CartDrawer>`，在商品详情/列表织入四态动作组件（直购/询价/候补/仅展示），在宿主布局内创建 `/checkout`、`/orders/[id]`、`/account` 页面；<br>5. **自动化验收（Verification）**：执行自检脚本输出融合报告 |
| **`ai-integration/skills/exportshop-integrate/SKILL.md`** | 遵循通用 Agent Skill 规范封装的技能包（含 `references/api-contracts.md`、`references/theme-tokens.md`、`references/snippets/`），客户可直接放入独立站仓库的 `.agents/skills/` 或 `.claude/skills/` 供 AI 自动激活 |
| **`ai-integration/verify-integration.mjs`** | 跨框架黑盒融合自检脚本：自动探测宿主站挂载后的 `/api/commerce/market`、`/api/commerce/catalog/products`、HMAC Cookie 签发、缺少 `Idempotency-Key` 时的 `400` 拦截、CSS 全局污染扫描与端到端测试下单 |

### 3.4 通用开源演示与测试商城需求（`apps/demo-storefront`）
基于 MIT 开源的 **`medusajs/nextjs-starter-medusa`** 改造构建平台自带的标准独立站演示与测试工程：
- **架构改造**：移除原模板直连 Medusa 后端的耦合调用，全面改为挂载 `@exportshop/storefront-sdk`（`app/api/commerce/[...path]/route.ts`）并使用 `@exportshop/storefront-kit` 组件完成加购、结账、查单、退货、询价与候补。
- **全场景通用演示种子数据**：预置一套“全球设计生活馆（ExportShop Atelier）”多语言（英/中）多市场（美国 USD、欧盟 EUR、英国 GBP、日本 JPY）演示商品集，完整覆盖 **常规现货直购（`online_purchase`）**、**定制私洽询价（`inquiry`）**、**售罄新品候补（`waitlist`）**、**典藏非卖展品（`showcase_only`）** 四类商品。
- **实时宿主风格融合演示栏（Demo Theme Bar）**：演示站内置一键切换 **3 套截然不同的品牌独立站主题**（如 *Minimal Gallery 极简画廊白*、*Obsidian Tech 暗黑先锋科技*、*Warm Editorial 暖调衬线杂志*），直观证明同一套商城组件仅靠 `--es-*` 变量即可无缝融入任意客户独立站风格。

---

## 4. 多租户开通与全球化跨境场景需求

### 4.1 租户声明式配置（`tenant.config.ts`）与物理隔离
- **物理隔离**：每个品牌租户独立运行一个 Medusa 实例与独立 PostgreSQL 数据库，收款账号、客户隐私与订单数据彻底隔离；所有租户共享同一套平台 npm/workspace 包版本。
- **单一事实配置（`tenant.config.ts`）**：集中声明租户 ID、签约主体国家（`entity.country`）、启用语言（`locales`，驱动官方 `@medusajs/translation`）、目标市场（`markets`：币种、覆盖国家、含税口径、税务引擎）、收款渠道（`payments`）、多发货库位与路由策略（`fulfillment` + `highValue` 阈值）、物流轨迹聚合（`tracking`）、销售方式与询价渠道（`salesModes` + `inquiryChannels`）、登录方式、邮件服务、客服（Chatwoot）与隐私合规开关。

### 4.2 租户开通自动化阻断式校验（`tools/provision`）
开通工具读取 `tenant.config.ts` 时必须执行以下 5 项强校验，任一失败立即阻断并给出修复指引：
1. **主体与收款合规校验**：例如中国大陆（`CN`）主体配置 `stripe` 或 `airwallex` 在线收单时必须直接拒绝并说明合规原因（两者独立站 Checkout 收单均需香港或海外主体）。
2. **市场交易闭环校验**：每个目标市场必须至少有 1 种可用收款渠道，且至少被 1 个发货库位服务（`serves`）。
3. **币种与税制完整性校验**：每个市场均已明确定义结算币种（含零小数位币种如 `jpy` 精度规则）及含税/不含税展示口径。
4. **销售方式配套校验**：如启用 `inquiry` 销售方式则必须至少配置 1 个 `inquiryChannels`。
5. **适配器能力与资金安全校验**：所选适配器的 `capabilities` 覆盖所需市场与特性；且**所有资金类适配器（扣款、退款）必须至少支持“服务商幂等键”或“按参考号查单”之一**，否则拒绝开通。

### 4.3 全球化三维适配矩阵

#### （1）收款主体所在地 × 收款服务商矩阵
| 收款主体所在地 | 允许启用的收款适配器 | 支持的海外买家终端支付方式与说明 |
| --- | --- | --- |
| **中国香港（HK）及亚太（SG/AU 等）** | **Stripe**、**PayPal**、**Airwallex** | 全渠道覆盖：Visa/Mastercard/Amex/银联/JCB 直刷、**Apple Pay / Google Pay**、**PayPal / Pay Later**、**Klarna / Afterpay**、欧洲本地银行（iDEAL/SEPA/BLIK）及亚太 160+ 本地钱包 |
| **美国、欧盟、英国等** | **Stripe**、**PayPal**、**Airwallex**（可选） | Stripe 开启 `automaticPaymentMethods: true` + PayPal 即可覆盖国际卡、Apple/Google Pay、Venmo、Klarna、Affirm 及欧美本地银行转账 |
| **中国大陆（CN）** | **PayPal**；<br>按需扩展大陆直签收单（Oceanpayment / Asiabill / 连连） | **严禁配置 Stripe 与 Airwallex 在线收单**；PayPal 企业号为通用保底，若纯大陆主体需内嵌信用卡直刷，启用大陆直签跨境收单适配器 |

#### （2）目标市场 × 币种与税制矩阵
| 目标市场 | 结算币种 | 前台价格口径 | 税务计算要求 |
| --- | --- | --- | --- |
| **美国（US）** | USD | 价外税（不含税展示，结账加税） | 支持内置税率表或对接 Avalara 实现多州地址级实时计税 |
| **欧盟（EU）** | EUR | 含税价展示（Tax Inclusive） | 按欧盟成员国配置 VAT |
| **英国（UK）** | GBP | 含税价展示（Tax Inclusive） | 独立配置英国 VAT |
| **加拿大、澳洲、亚太、日本** | CAD、AUD、HKD、SGD、JPY 等 | 按当地零售习惯配置 | 独立税区；**金额统一按主币单位存储，严格兼容 JPY 等零小数位币种格式化与支付报文** |
| **其他国际地区（兜底）** | USD | 不含税展示 | 归入 International 区域，**结账页明确提示进口关税由买家承担** |

#### （3）发货模式 × 物流履约矩阵
| 发货方式 | 对应适配器 | 核心履约能力要求 |
| --- | --- | --- |
| **国内跨境直发** | 手动发货 + 跟踪 → **4PX / 云途** | SKU 级海关报关属性（HS 编码、原产国、材质、申报价值、重量尺寸）、跨境面单获取 |
| **海外仓发货** | **ShipStation** / **海外仓 WMS** | 多库位库存同步、向海外仓下发指令并回传运单号 |
| **一件代发（Dropship）** | **代发供应商适配器** | 按代发库位独立拆单、带包裹号防重推送、供应商回填运单号 |
| **高价单件专线** | 商业快递（经 ShipStation 等） | 订单达高价阈值自动切换保价签收专线 |
| **多仓混合路由** | 多库位 + `routing` 策略 | 按“目标市场 × 实时库存 × 金额阈值”智能选仓（如 `nearest_in_stock`），支持一单拆多包裹 |

---

## 5. 核心业务流程与功能模块需求

### 5.1 四种统一销售方式（Sales Modes）
品类可设默认销售方式（`default_sales_mode`），商品留空时自动继承品类配置，也可单独覆盖；无有效价格的 `online_purchase` 商品自动安全降级为询价或不可购提示，永不报错崩溃：
1. **`online_purchase`（在线直购）**：展示本地币种价格、规格选择器、库存状态（现货 `in_stock` / 紧张 `low_stock` / 售罄 `out_of_stock`）及“加入购物袋”按钮。
2. **`inquiry`（定制/高客单询价）**：**严禁加入购物车**；展示“立即咨询/询价”按钮，点击后生成含商品名、规格、页面链接与语言的摘要，落库一条询价线索并跳转至租户配置的邮件 / WhatsApp / 企业微信等渠道。
3. **`waitlist`（缺货/新品候补）**：展示“到货通知登记”表单，采集邮箱与意向规格；当对应规格库存由 `0` 变更为可售时，自动通过发件箱发送一次性到货通知邮件。
4. **`showcase_only`（仅展示）**：仅作商品/展品图文参数陈列，隐藏所有加购、询价与支付按钮。

### 5.2 下单、结账复核与支付主流程

```mermaid
flowchart TD
    A["买家在独立站加购 (online_purchase)"] --> B["同源 /api/commerce/cart/*\n(服务端 HMAC 签名 Cookie)"]
    B --> C["填写收货地址 & 选择市场对应运费选项"]
    C --> D["服务端实时计算税费与优惠码核销"]
    D --> E{"结账前统一强复核\n价格 / 库存 / 销售方式 / 上下架"}
    E -- "复核失败" --> E1["拦截并返回统一错误码\n(如 PRICE_CHANGED / INSUFFICIENT_INVENTORY)"]
    E -- "复核通过" --> F["锁定支付金额快照 & 创建/复用单服务商支付会话"]
    F --> G["买家在第三方支付组件内付款\n(Stripe Payment Element / PayPal / Airwallex，平台零接触卡号)"]
    G --> H["平台回调网关 POST /hooks/platform/{provider}\n或定时主动查单 / 买家跳回触发"]
    H --> I["验签 & 写入 webhook_inbox 去重\n交由 pg-boss 异步按资源串行消费"]
    I --> J["调用唯一成单工作流 completeCartOnce\n(加分布式锁 cart:{cartId})"]
    J --> K{"成单校验\n购物车未完成 & 实付匹配快照 & 库存可扣减?"}
    K -- "校验通过" --> L["生成订单 & 写入永久只读订单快照\n预留库存转正式扣减"]
    L --> M["写入 outbox_message 发送多语言确认邮件\n签发订单访问令牌跳转确认页"]
    K -- "已成单且属同一笔支付" --> N["幂等返回已有订单"]
    K -- "已成单但属第二笔重复付款 (P-05)" --> O["自动发起全额原路退款并告警"]
    K -- "已收款但缺货/下架/金额不符 (P-06)" --> P["标记已付款待处理\n默认自动原路退款(可配转运营人工队列)"]
```

### 5.3 各子系统功能需求清单

#### （1）接入层接口契约（`@exportshop/storefront-sdk`）
统一挂载于 `/api/commerce`（可配置前缀）：
- `GET /api/commerce/market`：识别或切换访客所在市场、结算币种与语言（支持 Cookie 记忆）。
- `GET /api/commerce/catalog/categories`、`/categories/:handle`、`/products`、`/products/:handle`：返回按当前市场币种与语言（`@medusajs/translation`）整形好的目录、计算后的生效销售方式、库存三态及可执行操作。
- `GET/POST/PATCH/DELETE /api/commerce/cart` & `/cart/items` & `/cart/promotions`：购物车全生命周期管理（修改数量统一采用“设为 N”幂等语义）。
- `POST /api/commerce/checkout/address`、`/shipping`、`/payment-session`、`/complete`：分步结账与统一复核；地址步骤支持**收货地址与账单地址分离（`billingSameAsShipping` 默认勾选，取消可独立填写账单地址以满足欧美信用卡 AVS 校验与送礼场景）**，以及**独立营销邮件订阅显式勾选（`marketingOptIn` 欧盟/英/加默认不勾选并记录同意时间戳）**。
- `GET /api/commerce/orders/:id` & `POST /api/commerce/orders/guest-lookup`：支持凭登录态、本机 HMAC 游客订单访问令牌查看订单快照与物流轨迹；同时支持**跨设备游客凭“订单号 + Email 6 位一次性验证码（OTP）”**安全查单与发起售后（支持延迟异步支付的“支付确认中”中间态）。
- `/api/commerce/account/*`（海外原生账号体系与宿主双模式融合）：
  1. **免密与社交登录优先**：除邮箱密码外，原生支持 **Email 6 位一次性验证码（Email OTP / Magic Link）10 秒免密登录**（复用交易邮件通道，零跨国短信成本），以及 **Google OAuth** 与 **Sign in with Apple** 一键登录；付款成功确认页提供“用下单邮箱一键验证激活账号”无感转化入口；
  2. **已验证所有权自动合并与防越权认领**：严格要求**仅在邮箱经 OTP/验证链接或权威 OAuth（Google/Apple 已验证邮箱）确认所有权后**，才将跨方式登录自动归并至同一 `Customer` 并自动归拢历史同邮箱游客订单（严禁未验证邮箱直接认领历史订单防泄露收货住址）；
  3. **宿主独立站已有账号 SSO 信任桥接**：`storefront-sdk` 提供可选服务端钩子 `resolveHostUser(req)`——若宿主独立站原本已有会员系统（如 NextAuth / Clerk / Supabase），服务端可直接信任宿主传入的已验证 `{ email, externalUserId }` 静默映射商城 Customer，免除买家二次登录；
  4. **隐私主权**：多国地址簿管理、GDPR 个人数据导出与账号注销请求。
- `POST /api/commerce/returns`：买家自助提交退货 RMA 申请（基于官方 `returns-storefront` 流程增强未完结行项目防重）。
- `POST /api/commerce/waitlist` & `POST /api/commerce/inquiry`：缺货候补登记与询价线索创建（内置速率限制）。
- **14 类统一标准错误码**：`INSUFFICIENT_INVENTORY`、`PRODUCT_UNAVAILABLE`、`VARIANT_NOT_FOUND`、`PRICE_CHANGED`、`SHIPPING_UNAVAILABLE`、`PAYMENT_FAILED`、`PAYMENT_PROVIDER_UNAVAILABLE`、`PAYMENT_RECEIVED_ORDER_PENDING`、`IDEMPOTENCY_KEY_REQUIRED`、`IDEMPOTENCY_CONFLICT`、`REQUEST_IN_PROGRESS`、`AUTH_REQUIRED`、`RATE_LIMITED`、`BACKEND_UNAVAILABLE`。

#### （2）前端交易组件库（`@exportshop/storefront-kit`）
- **组件清单**：`<CommerceProvider>`、`<ProductAction>`（四态销售动作智能渲染）、`<CartDrawer>`、`<Checkout>`、`<OrderConfirmation>`、`<AccountCenter>`、`<ReturnRequest>`、`<WaitlistForm>`、`<InquiryModalOrButton>`，以及配套 Headless Hooks。
- **双形态构建**：① ESM + TypeScript npm 包（供 React / Next.js 宿主站引入）；② 预构建独立挂载包 `@exportshop/storefront-kit/embed`（供非 React / 静态独立站通过 `data-es-*` 属性或 `ExportShop.mount()` 挂载）。
- **内置客户端幂等引擎**：每次新用户交互动作自动生成新 UUID 注入 `Idempotency-Key`；网络超时自动重试时复用该 UUID；用户修改表单参数后自动轮换新 UUID。

#### （3）商城核心插件与后台扩展（`@exportshop/commerce-core`）
- **官方多语言集成**：启用 `@medusajs/translation`（`translation: true`），直接复用官方后台电子表格化多语言商品/品类翻译界面。
- **领域扩展与后台结构化 Widget**：品类扩展 `default_sales_mode`、`cover_image`、`rank`；商品扩展 `sales_mode`、`external_ref`（关联宿主独立站内容 ID）；SKU 扩展 `hs_code`、`origin_country`、`material`、`customs_value`、`weight` 与长宽高尺寸；在 Medusa Admin 提供结构化表单组件替代手填 JSON metadata。
- **`inquiry` 询价独立模块**：基于官方 `medusajs/b2b-starter-medusa` Quote 模块裁剪，独立建表并配备 Admin 线索筛选与状态跟进页（`新建 / 跟进中 / 已成交 / 已关闭`），支持 24 小时同联系方式+同规格防重合并。
- **`waitlist` 候补独立模块**：基于 `intuio-io/medusa-v2-restock-notification` 改造，独立建表（`(variant_id, email)` 唯一约束）并配备 Admin 管理页，库存 `0 → 可售` 时经发件箱发送一次性到货邮件。
- **订单履约、售后与客服协同**：Admin 订单页展示选仓路由结果、多包裹轨迹、“已付款待处理”异常队列与对账差异清单；集成开源 **Chatwoot**（官网挂件 + 联系人同步 + Chatwoot Dashboard App 会话侧边栏实时订单查询面板）；集成 **`orestbida/cookieconsent`** 合规组件及 GDPR 数据导出/删除单飞工作流。

---

## 6. 金融级交易一致性、幂等性与异常边界需求

平台在 `commerce-core` 中集中维护 `idempotency_record`（请求幂等）、`webhook_inbox`（回调收件箱）、`external_operation`（对外操作记录）、`outbox_message`（可靠发件箱）四张核心保障表，依托租户同一 PostgreSQL 上的 **`pg-boss`** 异步队列与 **Redis 分布式锁**，完整覆盖 **40 个并发与异常场景**（详见 [idempotency-design.md](idempotency-design.md)）：

1. **买家与后台写接口幂等（I-01 ~ I-11, A-01 ~ A-02）**：
   - 所有 POST/PATCH/DELETE 写请求强制携带 `Idempotency-Key`（普通写保留 24h，提交订单保留 72h）；同键同参原样回放（带 `Idempotent-Replayed: true` 头），同键异参返 `422 IDEMPOTENCY_CONFLICT`，处理中返 `409 REQUEST_IN_PROGRESS`，5xx 故障标 `failed_retryable` 允许原键重试。
   - 单车单服务商复用唯一有效支付会话；进入支付锁定金额快照防多标签页篡改购物车；限量优惠码事务内原子扣减；一次性验证令牌用后即焚；后台编辑带 `version` 乐观锁防多人覆盖。
2. **第三方支付/物流回调安全（P-01 ~ P-09）**：
   - 统一走 `POST /hooks/platform/{provider}`：先验签、按 `(provider, event_id)` 唯一落库 `webhook_inbox` 并立返 `2xx`，再由 `pg-boss` 异步按资源加锁串行消费。
   - **乱序与早到自愈**：遇乱序事件先主动查单补齐前置状态，未就绪或订单未落库则按 `1m → 5m → 30m → 2h → 6h` 指数退避重试，超 48 小时转 `dead` 死信告警。
   - **一车多付自动退（P-05）与已付未成单兜底（P-06）**：回调、回跳、查单三路共用 `completeCartOnce` 与 `cart:{cartId}` 锁；多余成功付款自动全额原路退款；已收款但缺货/下架/改价默认自动撤销或原路退款（支持租户配置切为“已付款待处理”转人工）。
3. **调用外部服务商防重（O-01 ~ O-08）与内部一致性（N-01 ~ N-10）**：
   - 扣款、退款、下物流单均先写 `external_operation` 并使用纯内部 ID 派生固定幂等键（如 `refund:{退款ID}`、`ship:{包裹ID}`）；网络超时进入 `unknown` 后**必须先查单核实状态再决定是否重提**。
   - 所有邮件、轨迹注册、客服同步、代发推送均写入 `outbox_message` 由 `pg-boss` 异步可靠投递；多资源加锁严格固定顺序 `cart → order → payment → variant` 并传 `ownerId`；订单快照写入后触发器级永久只读；开通与种子脚本幂等可重跑。

---

## 7. 非功能性需求（安全、对账、监控与数据保留）

- **安全与隐私**：平台全程不接触银行卡号（PCI 隔离）；密钥不出服务端；Cookie 强制 HMAC 签名 + `HttpOnly` / `Secure` / `SameSite`；公私缓存严格物理隔离；高频认证与线索接口强制速率限制；Admin 后台按商品/订单/售后/营销角色分权。
- **自动化对账与资金铁律**：每日自动执行**支付对账、退款对账、物流运单对账**，每小时执行**发件箱对账与卡住记录巡检**。**铁律：资金类账实差异仅告警并生成后台待处理清单，严禁程序自动改账或自动补退/补扣，必须由运营人员确认执行**。
- **数据保留策略**：`idempotency_record` 保留 24–72h（每小时清理）；`webhook_inbox` 已处理保留 90 天（大于最长重投窗口）；`outbox_message` 已发保留 30 天；**`external_operation` 资金类记录与所有未解决 `dead` 死信永久保留**。

---

## 8. 交付阶段规划与验收标准（Roadmap & DoD）

| 阶段 | 阶段名称 | 核心交付内容 | 完成验收标准（DoD） |
| --- | --- | --- | --- |
| **Phase 1** | **底座工程与核心接入链路** | 初始化 pnpm Monorepo；实现 `@exportshop/tenant-config`（含主体×收款×能力阻断式校验）与 `tools/provision`；实现 `@exportshop/commerce-core` 基础扩展（`@medusajs/translation`、销售方式继承、订单快照、幂等四表与请求幂等中间件、`pg-boss` 收发件箱）；实现 `@exportshop/storefront-sdk`（Web Standard Fetch 核心 + Next.js / Node HTTP 适配 + 14 类错误码） | 开通工具可一键初始化多市场租户数据库与种子数据；契约测试与核心加购/下单/幂等拦截自动化测试 100% 通过 |
| **Phase 2** | **支付税务闭环与通用开源演示站** | 接入 Stripe（开启 `automaticPaymentMethods`）、PayPal 社区 v2 适配器、内置税率表与多语言交易邮件（SendGrid/Resend）；实现 `/hooks/platform/{provider}` 与 `completeCartOnce`（含 P-05/P-06 资金兜底）；构建零样式污染的 `@exportshop/storefront-kit` 核心组件，并**基于 `medusajs/nextjs-starter-medusa` 改造落地 `apps/demo-storefront`（含 4 种销售模式种子与 3 套实时品牌风格切换演示）** | 在 `demo-storefront` 上跑通美（USD 价外税）与欧（EUR 含税）双市场下单、支付回调、退款全闭环；切换 3 套主题验证组件零样式冲突；40 场景核心支付与并发幂等测试通过 |
| **Phase 3** | **AI 对接套件与跨技术栈挂载包** | 打包 `@exportshop/storefront-kit/embed` 跨栈挂载脚本（支持非 React / 静态站 `data-es-*` 与 `mount()`）；编写完整的 **`ai-integration/AI-INTEGRATION-PLAYBOOK.md`**、可移植 **`SKILL.md`** 与 **`verify-integration.mjs`** 自动验收脚本；提供 1 个极简异构静态品牌站融合示例验证 AI 手册 | 按 AI 对接手册将商城并入异构示例品牌站后，宿主原有页面 0 像素样式污染，`verify:integration` 全项自检绿灯通过 |
| **Phase 4** | **跨境物流、账号、自助售后与后台 Widget** | SKU 报关属性与 Admin 结构化编辑 Widget；多库位自动选仓路由、一单多包裹与一件代发拆单；ShipStation + AfterShip 轨迹同步；买家账号中心、Google 登录与游客同邮箱绑单；基于官方 `returns-storefront` 落地自助退货申请与后台审核退款 | 多仓自动路由拆单、轨迹更新通知、游客下单后注册认领订单、买家自助退货至原路退款端到端验收通过 |
| **Phase 5** | **询价、候补、Chatwoot 客服、合规与对账** | 基于 `b2b-starter-medusa` 裁剪落地 `inquiry` 模块与后台跟进页（邮件/WhatsApp/微信跳转）；基于 `medusa-v2-restock-notification` 落地 `waitlist` 到货通知；对接 Chatwoot 挂件与会话侧边栏订单面板；集成 `orestbida/cookieconsent` 与个人数据导出/注销工作流；上线每日对账与告警任务 | 客服聊天侧边栏实时查单可用；询价 24h 防重合并与后台跟进可用；库存补货自动触发单次候补邮件；对账差异注入测试准确生成告警工单 |
| **Phase 6** | **自研跨境专属适配器与多租户沙箱矩阵** | 自研 Airwallex（香港/海外主体多币种与本地支付）、4PX / 云途（国内跨境直发面单）、海外仓 WMS 及按需扩展的大陆直签收单适配器；构建 3 套标准租户模板（香港主体混合仓、欧美主体本地仓、大陆主体直发）全自动沙箱回归 | 全部自研适配器通过 CI 沙箱测试；3 套标准租户仅凭 `tenant.config.ts` 与种子数据零代码开通并跑通端到端验收 |

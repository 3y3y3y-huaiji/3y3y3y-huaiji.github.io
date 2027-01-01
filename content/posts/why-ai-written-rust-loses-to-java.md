+++
title = "看 AI 糊过 Rust 借用检查器之后，3.05 倍的差距是怎么一层层叠出来的"
date = 2026-12-25T17:30:00+08:00
draft = false
author = "安卓人"
authors = ["安卓人"]
images = ["images/posts/ai-vs-rust-borrow-checker.jpg"]
description = "基于 OpenJDK 27.0.1.1 与 rustc 1.101.0 重测 7 组阶梯：只把 &str 换成 String（56.13 ms）就已抹平 Rust 对 Java 27（56.29 ms）的全部领先；再叠加 .collect()、Mutex 与 clone()，最终拉到 87.83 ms（比惯用写法慢 3.05 倍）。"
summary = "从 borrow checker 报错现场出发的最小复现，基于 OpenJDK 27.0.1.1 与 rustc 1.101.0 拆解 28.79 ms 到 87.83 ms 的 7 级台阶。"
tags = ["Rust", "Java", "AI", "性能", "编译器"]
categories = ["工程思考"]
+++

让 AI 写 Rust，经常能看到同一个过审套路。

刚起手还挺规矩，切几个 `&str`。一旦 `cargo check` 报生命周期错，它立马换一套稳过的模板：字段全改 `String`，切分顺手 `.collect::<Vec<&str>>()`，传参报 moved 就 `.clone()`，跨作用域改 Map 就套 `Arc<Mutex<...>>`。终端变绿，再附一句“已修复借用检查问题，代码更安全”。

这段绿色代码跑起来，和老老实实写的 Java 27 做同一个日志聚合任务，Rust 输了。常见第一反应不是怪默认 `SipHash`，就是笼统说一句“堆分配太多”。与其猜单点原因，不如直接把每一层退让拆成 7 级阶梯表看。

> **注**：本文实测数据已于 **2026-12-31** 使用 `OpenJDK 27.0.1.1`（`Temurin-27.0.1.1+4`）重新测量并更新。

## 测试口径与 7 级台阶结果

基准压到最小，没有多余包装：

- 环境：`Intel(R) Xeon(R) 6985P-C`（2 vCPU）
- 工具链：`rustc 1.101.0 (4fe83d837 2026-12-22)`（`-C opt-level=3`）vs `OpenJDK 27.0.1.1`（`Temurin-27.0.1.1+4`，2026-11-17）
- 任务：解析 50 万行 `ts|route|region|status|latency`（12 个不同 `route`、4 个 region、5 种 HTTP 状态码），用默认 `HashMap::new()` / `new HashMap<>()` 按 `route` 累加 `latency`，校验和必须等于 `124750000`。
- 预热与计时：独立最小循环（**非 JMH**）。Rust 5 轮预热 + 5 轮计时；Java 27 10 轮预热 + 7 轮计时。
- 插桩隔离：所有耗时来自完全无插桩的二进制；Rust 分配次数与字节数由独立的 `bench_alloc_only` 单独统计。

| 变体 | 最快 | Δms (vs 前一 Rust 级) | 中位 | 分配次数 | 分配字节 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 惯用 `&str`：<code>split('&#124;').next()</code> | 28.79 ms | — | 29.27 ms | 3 | 748 B |
| AI Rust 1：`String` + <code>split('&#124;').next()</code> | 56.13 ms | +27.34 | 56.66 ms | 2,000,003 | 17.33 MB |
| Java 27：<code>split("\\&#124;")</code> + `new ParsedEvent` | 56.29 ms | — | 56.76 ms | TLAB 未计 | TLAB 未计 |
| Java 27：`SHARED_LOCK` `synchronized` | 58.59 ms | — | 61.12 ms | TLAB 未计 | TLAB 未计 |
| AI Rust 2：`String` + <code>split('&#124;').collect::&lt;Vec&lt;&amp;str&gt;&gt;()</code> | 81.28 ms | +25.15 | 81.73 ms | 3,000,003 | 113.33 MB |
| AI Rust 3：+ `Mutex`，无 `clone` | 84.36 ms | +3.08 | 84.91 ms | 3,000,004 | 113.33 MB |
| AI Rust 4：+ `ev.route.clone()` + `Arc<Mutex>` | 87.83 ms | +3.47 | 88.76 ms | 3,500,004 | 120.29 MB |

![AI 绕过 Rust 借用检查器的经典写法](/images/posts/ai-vs-rust-borrow-checker.webp)

关于 Java 预热口径：OpenJDK 27 在 5 轮预热时仍会撞上冷启动 G1GC 停顿（最快 `53.74 ms`，中位拉到 **`278.15 ms`**）；预热提到 10 轮后，7 轮计时稳定落在 `[56.29, 57.73, 56.38, 58.24, 56.78, 56.61, 56.76]`（中位 `56.76 ms`）。

## 第一步：只换 `String`，领先优势就清零了

先看零拷贝的惯用写法基线：

```rust
let mut map: HashMap<&str, u64> = HashMap::new();
for line in input.lines() {
    let mut p = line.split('|');
    let (_, route, _, _) = (p.next(), p.next().unwrap(), p.next(), p.next());
    let latency: u64 = p.next().unwrap().parse().unwrap();
    *map.entry(route).or_insert(0) += latency;
}
```

整轮 **`28.79 ms`**（中位 `29.27 ms`），只触发 **`3` 次分配、`748 B`**。

`AI Rust 1` 只做了一件事：把 4 个字符串字段从借用切片换成拥有的 `String`，迭代器不动，还是惰性 `split('|').next()`。Rust 的 `String` 没有 SSO（小字符串优化），十几个字节的字段同样要真走堆分配。4 个字段 × 50 万行，直接凭空多出 **`2,000,000` 次堆分配、`17.33 MB`**，耗时跳到 **`56.13 ms`**（`+27.34 ms`，中位 `56.66 ms`）。

对照无锁 Java 27：**`56.29 ms`**（中位 `56.76 ms`）。最快差 `0.16 ms`，中位差 `0.10 ms`，基本打平。在 OpenJDK 27 面前，压根不用等后面的 `.collect()` 和 `Mutex`，光把借用换成所有权，Rust 的吞吐红利就已经交回去了。

## 第二步：一行 `.collect()` 砸出 96 MB 流量

`AI Rust 2` 只改了切分方式：把惰性 `split('|').next()` 换成 `split('|').collect::<Vec<&str>>()`。

这一行单独吃掉 **`+25.15 ms`**，把总耗时从 `56.13 ms` 推到 **`81.28 ms`**（中位 `81.73 ms`）——比无锁 Java 27（`56.29 ms`）慢约 **`44.4%`**。

算一下就很清楚。`collect::<Vec<&str>>()` 没给初始容量，每行 5 个字段，临时 `Vec` 每次都得走 `0 -> 4 -> 8` 两次扩容。按 `(4 + 8) × 16 B = 192 B` 计算，50 万行下来就是：

- 多出来 **`+1,000,000` 次堆分配**
- 多出来 **`+96.00 MB`**（十进制 MB，折算约 `91.55 MiB`）的分配流量

真要按切片下标取值，在循环外复用一个 `Vec` 配合 `Vec::clear()`，或者直接落栈上定长数组 `[&str; 5]`，这 100 万次分配本来就不该存在。

## 第三步：单线程 `Mutex` 与 `ev.route.clone()`

最后补齐 AI 最典型的“稳过模板”：

```rust
struct ParsedEvent { ts: String, route: String, region: String, status: String, latency: u64 }

let map = Arc::new(Mutex::new(HashMap::<String, u64>::new()));
for line in input.lines() {
    let c: Vec<&str> = line.split('|').collect();
    let ev = ParsedEvent {
        ts: c[0].into(), route: c[1].into(),
        region: c[2].into(), status: c[3].into(),
        latency: c[4].parse().unwrap(),
    };
    // 实测配合 black_box(&ev) 防编译器把未读取字段做死代码消除（DCE）
    *map.lock().unwrap().entry(ev.route.clone()).or_insert(0) += ev.latency;
}
```

最后 **`6.55 ms`** 拆成两级看：

- **`AI Rust 3`（只加 `Mutex`，无 `clone`）**：`81.28 -> 84.36 ms`（`+3.08 ms`，中位 `84.91 ms`），多 `1` 次锁包装分配（`3,000,004` 次）。单线程无竞争快路径折合每轮约 **`6.2 ns`**（`3.08 ms / 500,000`）。
- **`AI Rust 4`（再加 `ev.route.clone()` + `Arc<Mutex>`）**：`84.36 -> 87.83 ms`（`+3.47 ms`，中位 `88.76 ms`），再多出 **`500,000` 次分配、`+6.96 MB`**。

汇总下来：

- 比惯用 `&str` 基线（`28.79 ms`）慢 **`3.05` 倍**（中位 `88.76` vs `29.27 ms`，`3.03` 倍）。
- 比 Java 27 无锁版（`56.29 ms`）慢约 **`56.0%`**（中位 `88.76` vs `56.76 ms`，**`56.4%`**）。
- 比 Java 27 `SHARED_LOCK` 版（`58.59 ms`）慢约 **`49.9%`**（中位 `88.76` vs `61.12 ms`，**`45.2%`**）。

至于 **`SipHash 1-3`**，它不是这 **`3.05` 倍**差距的主因[^1]：所有 Rust 变体都用默认 `SipHash 1-3`，`28.79 ms` 的基线一样在背它。

## Java 27 凭什么稳在 56–59 ms

Java 对照组同样写得朴素，为了防 C2 锁消除，特意挂了静态 `SHARED_LOCK`：

```java
static final Object SHARED_LOCK = new Object(); // 防 C2 锁消除
for (String line : lines) {
    String[] c = line.split("\\|");
    ParsedEvent ev = new ParsedEvent(c[0], c[1], c[2], c[3], Long.parseLong(c[4]));
    synchronized (SHARED_LOCK) { map.merge(ev.route(), ev.latency(), Long::sum); }
}
```

加锁前后差得很清楚：`SHARED_LOCK` 版 `58.59 ms`（中位 `61.12 ms`），比无锁版 `56.29 ms`（中位 `56.76 ms`）慢 **`+2.30 ms`（最快）/ `+4.36 ms`（中位）**，折合单线程无竞争快路径约 **`4.6–8.7 ns/次`**，与 Rust 无竞争 `std::sync::Mutex` 的 **`~6.2 ns/次`** 处在同一量级。不过这是**单线程无竞争**的数字，真到多线程抢锁是另一回事。

两边真正拉开差距的是默认运行时路径的成本结构：

- **分配路径**：Linux 下 Rust 默认走 `glibc malloc/free`，350 万次进出通用堆分配器，每一次都要实打实走分配器。HotSpot 27 走 TLAB bump-pointer 顺序分配，再靠 C2 逃逸分析标量替换把短命对象压掉；表里 `TLAB 未计` 不是 Java 分配免费，而是把 `String` / `String[]` 的开销打包摊给 TLAB 和 young-gen GC，分摊方式和逐对象 `malloc/free` 不同。
- **单字符切分**：别拿老皇历笑 `split("\\|")` 走正则了，JDK 对单字符转义早走了非正则快路径。
- **无竞争锁**：HotSpot 27 使用轻量级锁（lightweight locking，偏向锁已在 JDK 15 废弃移除）配合锁粗化，无竞争开销同样是个位数纳秒。

## 边界说明

把分配器换成 `mimalloc` / `jemalloc`，再换 `FxHash` / `ahash`，数字确实会好看一点。但那只是压单价——只要代码里还留着 **`3,500,004` 次分配** 和 **50 万次锁操作**，底层优化再狠也是给本来不该干的活打折。

这组实测只覆盖**单线程、充分预热（Java 10 轮）、内存宽裕**的吞吐场景。冷启动、RSS 内存上限、无 GC 长尾停顿（就像 5 轮预热时撞到的 `278.15 ms` G1GC 停顿），以及编译期强制处理的 `Option` / `Result` 错误分支，都不在这块秒表里。

说到底，Rust 的性能天花板确实高，但为了绕过借用检查器把 `String`、`.collect()`、`.clone()` 和 `Arc<Mutex>` 一层层叠上去，跑输现代 JVM 一点也不冤。

[^1]: `SipHash 1-3` 由全部 Rust 变体共担（Java `String.hashCode()` 使用简单的多项式哈希，且仅在复用同一 `String` 实例时命中缓存），非 `3.05` 倍落差主因。

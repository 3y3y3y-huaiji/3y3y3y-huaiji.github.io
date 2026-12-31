+++
title = "看 AI 糊过 Rust 借用检查器之后，3.05 倍的差距是怎么一层层叠出来的"
date = 2026-12-25T17:30:00+08:00
draft = false
author = "安卓人"
authors = ["安卓人"]
images = ["images/posts/ai-vs-rust-borrow-checker.jpg"]
description = "基于 OpenJDK 27.0.1.1 与 rustc 1.101.0 重测 7 组阶梯：只把 &str 换成 String（56.13 ms）就已抹平 Rust 对 Java 27（56.29 ms）的全部领先；再叠加 .collect()、Mutex 与 clone()，最终拉到 87.83 ms（比惯用写法慢 3.05 倍）。"
summary = "从 borrow checker 报错现场出发的最小复现：作废被 CountingAlloc 污染的首轮数据，用 OpenJDK 27.0.1.1 重跑 28.79 ms 到 87.83 ms 的 7 级台阶。"
tags = ["Rust", "Java", "AI", "性能", "编译器"]
categories = ["工程思考"]
+++

让 AI 写 Rust，经常能看到一个很熟悉的画面。

开头它还挺规矩，给你切几个 `&str` 切片。两秒后 `cargo check` 报了个生命周期错，它立马换一套写法：字段全改 `String`，切分顺手 `.collect::<Vec<&str>>()`，传参报 moved 就 `.clone()`，跨作用域要改 Map 就套层 `Arc<Mutex<...>>`。终端变绿，AI 顺手补一句：“已解决借用检查问题，代码更安全健壮了。”

把这段“绿色代码”拿去跟隔壁老老实实写的 Java 27 跑同一个日志聚合任务，Rust 输了。

群里常见第一反应是：“还不是默认 `SipHash` 拖后腿？”或者“满地 `String` 肯定慢”。索性搭个最小复现，一层一层拆开跑一遍。

> **注**：本文实测数据已于 **2026-12-31** 使用 `OpenJDK 27.0.1.1`（`Temurin-27.0.1.1+4`）重新测量并更新。

## 复现条件，以及我先踩的第一个坑

环境压到最朴素，没有花活：

- 机器：`Intel(R) Xeon(R) 6985P-C`（2 vCPU）
- 工具链：`rustc 1.101.0 (4fe83d837 2026-12-22)`（`-C opt-level=3`）vs `OpenJDK 27.0.1.1`（`Temurin-27.0.1.1+4`，2026-11-17）
- 任务：解析 50 万行 `ts|route|region|status|latency`（数据集包含 12 个不同 `route`、4 个 region、5 种 HTTP 状态码），用默认 `HashMap::new()` / `new HashMap<>()` 按 `route` 累加 `latency`，校验和必须等于 `124750000`。
- 预热与计时：独立最小循环（**非 JMH**）。Rust 5 轮预热 + 5 轮计时；Java 27 10 轮预热 + 7 轮计时。

一开始我图省事，想一轮就把耗时和分配次数一块抓出来，于是挂了个 `#[global_allocator]` + `CountingAlloc`，每次分配跑一次 `AtomicUsize::fetch_add`。结果数据出来明显不对劲——拆掉探针重跑才发现，我自己装的 `CountingAlloc` 光记账就在 `AI Rust 1` 上多加了 **`+8.81 ms`**（`56.13 -> 64.94 ms`），在 `AI Rust 4` 上多加了 **`+13.26 ms`**（`87.83 -> 101.09 ms`），整整 **`8.8–13.3 ms`** 的原子操作噪声。

挺丢人的。首轮数据直接作废，把两件事拆开：所有耗时全部来自**完全无插桩**的二进制，分配次数和字节数交给单独的 `bench_alloc_only` 去数。

重跑完的 7 级台阶长这样：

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

表摊开之前，顺手把 Java 预热现场也放这儿。用 5 轮预热跑冷启动的 OpenJDK 27 时，正好撞上一次 G1GC 停顿：最快 `53.74 ms`，中位数直接飙到 **`278.15 ms`**。把 Java 预热提到 10 轮后，7 轮计时才稳在 `[56.29, 57.73, 56.38, 58.24, 56.78, 56.61, 56.76]`（中位 `56.76 ms`）。预热完成后的吞吐非常稳，但冷启动阶段的 GC 长尾停顿也是真撞见了。

## 第一步：只把 `&str` 换成 `String`，领先优势就清零了

先看基线，正常的零拷贝 Rust 怎么写：

```rust
let mut map: HashMap<&str, u64> = HashMap::new();
for line in input.lines() {
    let mut p = line.split('|');
    let (_, route, _, _) = (p.next(), p.next().unwrap(), p.next(), p.next());
    let latency: u64 = p.next().unwrap().parse().unwrap();
    *map.entry(route).or_insert(0) += latency;
}
```

整轮 **`28.79 ms`**（中位 `29.27 ms`），全篇只有 **`3` 次分配、`748 B`**。

现在做 AI 绕过借用检查器的第一步：把 4 个字符串字段换成拥有的 `String`，先不改迭代方式，继续用惰性的 `split('|').next()`。因为 Rust 的 `String` 没有 SSO（小字符串优化），哪怕只有十几个字节也得真进堆，4 个字段乘以 50 万行直接多出来 **`2,000,000` 次堆分配、`17.33 MB`**，耗时从 `28.79 ms` 涨到 **`56.13 ms`**（`+27.34 ms`，中位 `56.66 ms`）。

旁边就是无锁的 Java 27：**`56.29 ms`**（中位 `56.76 ms`）。

两边最快差 `0.16 ms`，中位差 `0.10 ms`——**几乎完全打平**。在 OpenJDK 27 上，根本用不着等后面的 `.collect()` 和 `Mutex`，光把借用切片换成拥有的 `String`，Rust 的吞吐领先优势就已经掉光了。

## 第二步：一行看着很无辜的 `.collect()`

在 `AI Rust 2` 里，只改了一个地方：把惰性 `split('|').next()` 换成 `split('|').collect::<Vec<&str>>()`。

这一行直接吃掉 **`+25.15 ms`**，耗时从 `56.13 ms` 掉到 **`81.28 ms`**（中位 `81.73 ms`）——已经比无锁 Java 27（`56.29 ms`）慢了约 **`44.4%`**。

算一下就明白为什么这么贵。`collect::<Vec<&str>>()` 没预设容量，这行日志有 5 个字段，所以每扫一行，这个临时 `Vec` 都要经历 `0 -> 4 -> 8` 两次扩容。按 `(4 + 8) × 16 B = 192 B` 算，乘以 50 万行就是：

- 多出来 **`+1,000,000` 次堆分配**
- 多出来 **`+96.00 MB`**（十进制 MB，折算约 `91.55 MiB`）的分配流量

当然，这测的是循环里直接写 `collect()` 的朴素写法；真要拿切片下标，在循环外复用一个 `Vec` 配合 `Vec::clear()`，或者直接落进栈上的定长数组 `[&str; 5]`，这 100 万次分配根本不用发生。

## 第三步：单线程 `Mutex` 和 `ev.route.clone()`

最后是 AI 最爱交差的那套过审模板：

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

把最后 **`6.55 ms`** 拆成两级看：

- **`AI Rust 3`（只加 `Mutex`，去掉 `clone`）**：`81.28 -> 84.36 ms`（`+3.08 ms`，中位 `84.91 ms`），多 `1` 次锁包装分配（`3,000,004` 次）。单线程无竞争快路径下，每轮加解锁约 **`6.2 ns`**（`3.08 ms / 500,000`）。
- **`AI Rust 4`（再加回 `ev.route.clone()` + `Arc<Mutex>`）**：`84.36 -> 87.83 ms`（`+3.47 ms`，中位 `88.76 ms`），再多出 **`500,000` 次分配、`+6.96 MB`**。

到这一步，总结果已经很清楚了：

- 比惯用 `&str` 基线（`28.79 ms`）慢了 **`3.05` 倍**（中位 `88.76` vs `29.27 ms`，慢 `3.03` 倍）。
- 比 Java 27 无锁版（`56.29 ms`）慢约 **`56.0%`**（中位 `88.76` vs `56.76 ms`，慢 **`56.4%`**）。
- 比 Java 27 `SHARED_LOCK` 版（`58.59 ms`）慢约 **`49.9%`**（中位 `88.76` vs `61.12 ms`，慢 **`45.2%`**）。

顺带交代 **`SipHash 1-3`**：它不是这 **`3.05` 倍**差距的主因[^1]。全部 Rust 变体用的都是同一套默认 `SipHash 1-3`，`28.79 ms` 的基线也在扛着它。

## Java 27 这边凭什么这么稳？

对照组的 Java 代码其实一点也不花哨，为了防止 C2 把锁直接消除掉，还专门挂了个 `SHARED_LOCK`：

```java
static final Object SHARED_LOCK = new Object(); // 防 C2 锁消除
for (String line : lines) {
    String[] c = line.split("\\|");
    ParsedEvent ev = new ParsedEvent(c[0], c[1], c[2], c[3], Long.parseLong(c[4]));
    synchronized (SHARED_LOCK) { map.merge(ev.route(), ev.latency(), Long::sum); }
}
```

这次 OpenJDK 27 里锁的开销很直观：`SHARED_LOCK` 版 `58.59 ms`（中位 `61.12 ms`），比无锁版 `56.29 ms`（中位 `56.76 ms`）慢了 **`+2.30 ms`（最快）/ `+4.36 ms`（中位）**，折合单线程无竞争快路径约 **`4.6–8.7 ns/次`**——和 Rust 这边无竞争 `std::sync::Mutex` 的 **`~6.2 ns/次`** 就在同一个个位数纳秒档位。注意这里测的都是**单线程无竞争**的快路径，真到多线程争抢时是另一套性能曲线。

两边真正拉开差距的是默认运行时路径：

- **分配路径**：Linux 下 Rust 默认走 `glibc malloc/free`，350 万次进出堆分配器每一次都是硬开销。HotSpot 27 走的是 TLAB bump-pointer 顺序分配，配合 C2 逃逸分析标量替换减少短命对象落堆；表里标 `TLAB 未计` 不是 Java 分配零成本，而是它把 `String` / `String[]` 的字节分配记在 TLAB 和后续 young-gen GC 上，分摊方式和逐对象 `malloc/free` 不一样。
- **切分字符串**：别再用老印象笑 `split("\\|")` 走正则了，JDK 对这种单字符转义早走了非正则快路径。
- **无竞争锁**：HotSpot 27 用的是轻量级锁（lightweight locking，偏向锁早在 JDK 15 就废弃移除了）配合锁粗化；和 Rust 的 `std::sync::Mutex` 一样，无竞争时都是个位数纳秒。

## 边界摆在这儿

换成 `mimalloc` / `jemalloc` 再配 `FxHash` / `ahash` 会快一点，但救的是单价。只要代码里还躺着 **`3,500,004` 次分配** 和 **50 万次锁操作**，底层换得再好也只是给多余工作打折。

这组数据只覆盖**单线程、充分预热（Java 10 轮）、内存宽裕**的吞吐场景。冷启动、RSS 内存上限、无 GC 长尾停顿（就像前面 5 轮预热实测撞见的 `278.15 ms` G1GC 停顿），以及编译期强制处理的 `Option` / `Result` 错误分支，全都不在这块秒表里。

说到底，Rust 的性能余量给得很厚，但只要为了过编译顺手把 `String`、`.collect()`、`.clone()` 和 `Arc<Mutex>` 一层层糊上去，跑输现代 JVM 一点也不冤。

[^1]: `SipHash 1-3` 由全部 Rust 变体共担（Java `String.hashCode()` 使用简单的多项式哈希，且仅在复用同一 `String` 实例时命中缓存），非 `3.05` 倍落差主因。

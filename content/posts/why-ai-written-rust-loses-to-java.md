+++
title = "Rust 的性能余量是怎么花光的：50 万行日志聚合的成本拆解"
date = 2026-12-25T17:30:00+08:00
draft = false
author = "安卓人"
authors = ["安卓人"]
images = ["images/posts/ai-vs-rust-borrow-checker.jpg"]
description = "50 万行无插桩实测：仅 String 的 Rust（38.68 ms）仍快于 Java 17（62.25 ms）约 38%；collect 抹平差距，单线程 Mutex 与 clone() 使其慢 31%–32%。"
summary = "7 组阶梯实测：从 19.80 ms 零拷贝到 81.47 ms 防御性 Rust，逐项拆解分配与原子锁成本。"
tags = ["Rust", "Java", "AI", "性能", "编译器"]
categories = ["工程思考"]
+++

`Intel(R) Xeon(R) 6985P-C`（2 vCPU）；`rustc 1.101.0 (4fe83d837 2026-12-22)`（`-C opt-level=3`）vs `OpenJDK 17.0.21.1`（5 轮预热后取 5 轮最快与中位）。解析 50 万行 `ts|route|region|status|latency`，默认 `HashMap::new()` / `new HashMap<>()` 按 `route` 累加 `latency`，校验和 `125748400`。

首轮 `#[global_allocator]` + `CountingAlloc`（`AtomicUsize::fetch_add`）引入 `8.1–15.5 ms` 噪声作废；耗时改取无插桩二进制，分配由 `bench_alloc_only` 单独统计。

| 变体 | 最快 | Δms | 中位 | 分配次数 | 字节 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 惯用 `&str`：<code>split('&#124;').next()</code> | 19.80 ms | — | 20.03 ms | 3 | 748 B |
| AI Rust 1：`String` + <code>split('&#124;').next()</code> | 38.68 ms | +18.88 | 39.35 ms | 2,000,003 | 25.2 MB |
| Java 17：`SHARED_LOCK` `synchronized` | 61.61 ms | — | 64.69 ms | TLAB 未计 | TLAB 未计 |
| Java 17：<code>split("\\&#124;")</code> + `new ParsedEvent` | 62.25 ms | — | 64.80 ms | TLAB 未计 | TLAB 未计 |
| AI Rust 2：`String` + <code>split('&#124;').collect::&lt;Vec&lt;&amp;str&gt;&gt;()</code> | 63.33 ms | +24.65 | 64.52 ms | 3,000,003 | 121.2 MB |
| AI Rust 3：+ `Mutex`，无 `clone` | 75.10 ms | +11.77 | 76.53 ms | 3,000,004 | 121.2 MB |
| AI Rust 4：+ `ev.route.clone()` + `Arc<Mutex>` | 81.47 ms | +6.37 | 83.91 ms | 3,500,004 | 131.4 MB |

![AI 绕过 Rust 借用检查器的经典写法](/images/posts/ai-vs-rust-borrow-checker.webp)

仅改 `String` 仍快于 Java 17（`62.25 ms`）约 `38%`；`collect` 抹平差距；叠加单线程 `Mutex` 与 `clone()` 后比基线慢 `4.1` 倍，比 Java 17 慢 `31%–32%`。`SipHash 1-3` 由 Rust 变体共担，不是主因[^1]。

## `19.80 -> 38.68 ms`：`String`

```rust
let mut map: HashMap<&str, u64> = HashMap::new();
for line in input.lines() {
    let mut p = line.split('|');
    let (_, route, _, _) = (p.next(), p.next().unwrap(), p.next(), p.next());
    let latency: u64 = p.next().unwrap().parse().unwrap();
    *map.entry(route).or_insert(0) += latency;
}
```

字段改为 `String`（仍惰性 `split('|').next()`），新增 `2,000,000` 次堆分配（`+25.2 MB`），仍比 Java 17 最快值快约 `38%`。

## `38.68 -> 63.33 ms`：`collect`

`split('|').collect::<Vec<&str>>()` 未预设容量，每行触发 `0 -> 4 -> 8` 两次扩容：`(4 + 8) × 16 B = 192 B` × 50 万行 = `+1,000,000` 次、`+96.0 MB`（十进制 MB，约 `91.55 MiB`）。中位比 Java 17（`64.80 ms`）快 `0.28 ms`。

## `63.33 -> 81.47 ms`：`Mutex` 与 `clone`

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
    // 实测配合 black_box(&ev) 防 DCE
    *map.lock().unwrap().entry(ev.route.clone()).or_insert(0) += ev.latency;
}
```

- **AI Rust 3**：`+1` 次锁包装，单轮无竞争锁约 `23.5 ns`（`11.77 ms / 500,000`）；去掉 `ev.route.clone()`（比 AI Rust 4 少 `500,000` 次分配、`10.2 MB`）。
- **AI Rust 4**：最快对 Java 17 无锁版（`62.25 ms`）慢约 `31%`、对 `SHARED_LOCK`（`61.61 ms`）慢约 `32%`；中位分别慢约 `29.5%`（`64.80 ms`）与 `29.7%`（`64.69 ms`）。

## Java 17 对照

```java
static final Object SHARED_LOCK = new Object(); // 防 C2 锁消除
for (String line : lines) {
    String[] c = line.split("\\|");
    ParsedEvent ev = new ParsedEvent(c[0], c[1], c[2], c[3], Long.parseLong(c[4]));
    synchronized (SHARED_LOCK) { map.merge(ev.route(), ev.latency(), Long::sum); }
}
```

`61.61 ms` vs `62.25 ms` 倒挂 `0.64 ms`，落在 5 轮波动内。Linux 下 Rust 默认走 `glibc malloc/free`，HotSpot 17 走 TLAB bump-pointer + C2 逃逸分析标量替换；JDK 17 `split("\\|")` 走非正则快路径；`std::sync::Mutex` 无竞争仍执行用户态原子 CAS，HotSpot 17 用轻量级锁 + 锁粗化压平开销。

## 边界

换 `mimalloc` / `jemalloc`、`FxHash` / `ahash` 只降单价，不消 `3,500,004` 次分配与原子指令。本组仅覆盖单线程、5 轮预热、内存宽裕的 C2 甜点区吞吐；冷启动（CLI / Serverless）、RSS 上限、无 GC 尾延迟及 `Option` / `Result` / `match` 编译期错误分支约束不在测度内。

[^1]: `SipHash 1-3` 由全部 Rust 变体共担（Java `String.hashCode()` 仅复用同一实例才命中缓存），非 `4.1` 倍落差主因。

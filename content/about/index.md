+++
title = "关于"
date = 2026-12-25T18:15:00+08:00
draft = false
author = "安卓人"
description = "苏铭楷（Mingkai Su / 安卓人）：独立开发者，Fermix 语言与 Qedium 浏览器端 Lean 4 IDE 作者，专注编译器、内存安全与形式化验证。"
summary = "苏铭楷（Mingkai Su / 安卓人）的个人简介：Fermix 系统语言、Qedium Lean 4 Wasm IDE、形式化验证预印本与联系方式。"
keywords = ["苏铭楷", "Mingkai Su", "安卓人", "Fermix", "Qedium", "Lean 4", "编译器", "内存安全", "形式化验证", "WebAssembly"]
images = ["images/og-about.png"]
+++

我是**苏铭楷**（Mingkai Su，网名**安卓人** / `3y3y3y-huaiji`），驻中国的独立开发者，主要做编译器、内存安全与 Lean 4 形式化验证（Rust / C23 / WebAssembly）。

这个博客是我的公开工程笔记本，只放跑过编译器、证明内核或真机基准测试的实测记录与开源进展。

## 正在做的项目

- **[Fermix](https://github.com/fermix-lang)**：面向系统编程的内存安全语言，附带 Lean 4 形式化证明与微内核实验（`fermix-os`），输出干净的 ISO C23。此前已用 Fermix 在上游 C 库 **yyjson**（`#339`）与 **mpack**（`#132`）中定位到 ASan/UBSan 漏掉的真实越界读写缺陷。
- **[Qedium](https://github.com/Qedium)**：基于 WebAssembly 的免安装浏览器端 Lean 4 IDE（[criticalthinking.de5.net](https://criticalthinking.de5.net/)），入选**阮一峰《科技爱好者周刊》第 420 期**，支持在浏览器里直接运行 Lean 4 与 Mathlib 4。
- **形式化验证与预印本**：围绕 Lean 4 / Mathlib 形式化与数论、计算物理问题撰写并归档可机检预印本。完整清单见站内 [研究与论文](/papers/)，配套证明与零浮点 Rust 校验代码托管在 [aixiv-research](https://github.com/androidpoeple-research-bot/aixiv-research)，学术归档见 ORCID [0009-0008-2312-6913](https://orcid.org/0009-0008-2312-6913)。

## 工作方式

核心原则很简单：口头论证不算数，结论必须交给编译器、证明内核或可复现基准来裁决。遇到新机制习惯先弄清它在分配器、内存布局与指令层面的真实行为，再落代码和证明；使用大模型协作时，则把裁决权固定在确定性测试、静态分析与反例上。

## 这个站点

站点基于 [Hugo Extended](https://gohugo.io/) 与 [Hextra](https://imfing.github.io/hextra/) 构建，经 GitHub Actions 完成格式、lint、类型检查、单元测试、工作流静态审计与产物契约校验后自动部署至 Cloudflare Pages。源码采用 `Apache-2.0 OR MulanPSL-2.0` 双协议，原创文章采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可。

## 联系与合作

目前开放远程全职或合约/顾问合作机会，欢迎通过领英或邮件联系；如文章中存在推导疏漏、数据偏差或反例，也欢迎直接提 Issue。

- **LinkedIn**：[mingkai-su-3989a2284](https://www.linkedin.com/in/mingkai-su-3989a2284/)
- **GitHub**：[3y3y3y-huaiji](https://github.com/3y3y3y-huaiji)
- **ORCID**：[0009-0008-2312-6913](https://orcid.org/0009-0008-2312-6913)
- **邮箱**： [sumingkai1@outlook.com](mailto:sumingkai1@outlook.com)
- **博客源码**：[3y3y3y-huaiji.github.io](https://github.com/3y3y3y-huaiji/3y3y3y-huaiji.github.io)

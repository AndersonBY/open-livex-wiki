import { BookOpen, GitBranch, Layers, ShieldAlert, X } from "lucide-react";
import { useEffect } from "react";

export interface GuideModalProps {
  open: boolean;
  onClose: () => void;
}

export function GuideModal({ open, onClose }: GuideModalProps) {
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      data-testid="guide-modal"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭说明遮罩"
        onClick={onClose}
        className="fixed inset-0 cursor-default bg-slate-900/35 backdrop-blur-[2px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="livex-guide-title"
        className="relative z-10 max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl select-text"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-xs">
              <BookOpen className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 id="livex-guide-title" className="text-base font-bold text-slate-900">
                LiveX Wiki · 业务知识图谱建模与消费说明
              </h2>
              <p className="text-xs text-slate-500">
                基于 OKF 开放知识框架、分层索引与 Git 治理的 Agent 知识底座
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            aria-label="关闭说明"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-5 text-xs leading-relaxed text-slate-600">
          {/* 1. Three-tier modeling */}
          <section className="space-y-2.5">
            <h3 className="flex items-center gap-2 text-[13px] font-bold text-slate-900">
              <Layers className="h-4 w-4 text-indigo-600" />
              <span>一、三层 OKF 知识建模（01 领域 → 02 场景 → 03 共享知识）</span>
            </h3>
            <div className="grid gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-amber-200/80 bg-amber-50/45 p-3">
                <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#f59e0b]" />
                  <span>01 领域 Domain</span>
                </div>
                <p className="mt-1.5 text-[11.5px] text-slate-600">
                  对应 <code className="rounded bg-white px-1 font-mono">domain-index/v1</code>
                  ，定义业务域职责边界、业务黑话别名与一级渐进式路由入口。
                </p>
              </div>
              <div className="rounded-xl border border-blue-200/80 bg-blue-50/45 p-3">
                <div className="flex items-center gap-1.5 font-semibold text-blue-900">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#6096f6]" />
                  <span>02 场景 Scene</span>
                </div>
                <p className="mt-1.5 text-[11.5px] text-slate-600">
                  对应 <code className="rounded bg-white px-1 font-mono">scene-index/v1</code>
                  ，承载四段式闭环（业务背景、变更历史、L1→L4 链路详解、待确认项）与代码仓 Commit
                  锚点。
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#94a3b8]" />
                  <span>03 共享知识 Infra</span>
                </div>
                <p className="mt-1.5 text-[11.5px] text-slate-600">
                  对应{" "}
                  <code className="rounded bg-white px-1 font-mono">infrastructure-index/v1</code>
                  ，抽离多场景共用的公共 SDK 与平台约束，变更强制触发 Owner 审批。
                </p>
              </div>
            </div>
          </section>

          {/* 2. Edge semantics */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-[13px] font-bold text-slate-900">
              <GitBranch className="h-4 w-4 text-indigo-600" />
              <span>二、双视图与关系边语义</span>
            </h3>
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 inline-flex shrink-0 items-center rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-600">
                  --- 领域归属
                </span>
                <p>
                  <strong className="text-slate-800">目录归属与检索路由（belongs_to）</strong>
                  ：表达场景或共享知识归属哪个领域维护，用于渐进式发现与 CODEOWNERS 责任划分。
                </p>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 inline-flex shrink-0 items-center rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700">
                  — 直接依赖
                </span>
                <p>
                  <strong className="text-slate-800">运行时调用与变更波及（depends_on）</strong>
                  ：表达上游场景对其他场景或共享知识的直接依赖，驱动一跳增量扩展与 Git Commit
                  变更影响面分析（Diff Impact）。
                </p>
              </div>
            </div>
          </section>

          {/* 3. Progressive 5-step consumption */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-[13px] font-bold text-slate-900">
              <ShieldAlert className="h-4 w-4 text-indigo-600" />
              <span>三、五步渐进式消费与停机护栏（Progressive Consumption）</span>
            </h3>
            <ol className="grid gap-2 sm:grid-cols-5">
              {[
                ["01 发现领域", "按摘要与别名定位候选业务域"],
                ["02 筛选场景", "读取域边界与目标场景全文"],
                ["03 锁定链路", "从「3. 链路详解」挑选相关接口链路"],
                ["04 展开依赖", "按 dependsOn 有界展开直接依赖并去重"],
                ["05 实时核验", "回源核对当前代码仓与配置并输出结论"],
              ].map(([stepTitle, desc]) => (
                <li
                  key={stepTitle}
                  className="rounded-lg border border-slate-200 bg-white p-2.5 shadow-2xs"
                >
                  <div className="font-semibold text-indigo-700">{stepTitle}</div>
                  <div className="mt-1 text-[11px] text-slate-500">{desc}</div>
                </li>
              ))}
            </ol>
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11.5px] text-amber-900">
              <strong>硬停机规则（Hard Stop）：</strong>
              消费会话对知识库严格只读；严禁将「4.
              待确认项」当作已核实事实；遇到循环依赖或锚点失效立即停止扩展并显式报告知识缺口。
            </div>
          </section>
        </div>

        <div className="mt-6 flex justify-end border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800"
          >
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}

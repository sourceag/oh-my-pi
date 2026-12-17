import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, SquareTerminal } from "lucide-react";
import { type ReactNode, type Ref, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { Row } from "./session";
import "./timeline.css";

export interface TimelineHandle {
	jump: (key: string) => void;
	bottom: () => void;
}

interface TimelineProps {
	rows: Row[];
	renderRow: (row: Row) => ReactNode;
	activeLabel?: string;
	hasOlder: boolean;
	loadingOlder: boolean;
	loadOlder: () => void;
	api: Ref<TimelineHandle>;
}

const endThreshold = 80;

export function Timeline({ rows, renderRow, activeLabel, hasOlder, loadingOlder, loadOlder, api }: TimelineProps) {
	const log = useRef<HTMLDivElement>(null);
	const [away, setAway] = useState(false);
	const earlier = hasOlder || loadingOlder;
	const list = useVirtualizer<HTMLDivElement, HTMLDivElement>({
		count: rows.length,
		getScrollElement: () => log.current,
		getItemKey: useCallback((index: number) => rows[index].key, [rows]),
		estimateSize: index => (rows[index].role === "assistant" ? 144 : 60),
		overscan: 5,
		// Keep the pager outside the row keys so the first message stays anchored on the last prepend.
		paddingStart: earlier ? 64 : 24,
		paddingEnd: 24,
		anchorTo: "end",
		followOnAppend: true,
		scrollEndThreshold: endThreshold,
		onChange: instance => setAway(!instance.isAtEnd()),
		observeElementRect: (instance, notify) =>
			observeElementRect(instance, rect => {
				// An expanding composer shrinks the viewport without resizing any messages.
				const height = instance.scrollRect?.height ?? 0;
				const distance = instance.getTotalSize() - height - (instance.scrollOffset ?? 0);
				notify(rect);
				if (rect.height < height && distance <= endThreshold) instance.scrollToEnd();
			}),
	});

	useLayoutEffect(() => list.scrollToEnd(), [list]);
	useImperativeHandle(
		api,
		(): TimelineHandle => ({
			bottom: list.scrollToEnd,
			jump(key) {
				const index = rows.findIndex(row => row.key === key);
				if (index < 0) return;
				list.scrollToIndex(index, {
					align: "center",
					onSettled: reached => {
						if (!reached) return;
						list.elementsCache.get(key)?.querySelector<HTMLElement>(".entry")?.focus({ preventScroll: true });
					},
				});
			},
		}),
		[list, rows],
	);

	return (
		<div className="timeline">
			<div className="log" ref={log}>
				<div className="transcript" style={{ height: list.getTotalSize() }}>
					{earlier && (
						<button type="button" className="timeline-earlier" disabled={loadingOlder} onClick={loadOlder}>
							{loadingOlder ? "正在加载…" : "加载更早的消息"}
						</button>
					)}
					{list.getVirtualItems().map(({ index, start }) => {
						const row = rows[index];
						const last = index === rows.length - 1;
						return (
							<div
								key={row.key}
								className="timeline-row"
								data-index={index}
								data-last={last || undefined}
								ref={list.measureElement}
								style={{ transform: `translateY(${start}px)` }}
							>
								<div className="entry" id={row.key} tabIndex={-1}>
									{renderRow(row)}
								</div>
								{last && activeLabel && (
									<div className="progress" role="status">
										<SquareTerminal />
										{activeLabel}…
									</div>
								)}
							</div>
						);
					})}
				</div>
			</div>
			{away && (
				<button type="button" className="latest" aria-label="回到最新消息" onClick={() => list.scrollToEnd()}>
					<ArrowDown />
				</button>
			)}
		</div>
	);
}

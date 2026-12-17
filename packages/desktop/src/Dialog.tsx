import { useMemo, useState } from "react";
import { parseHtmlForm, spansText, type FormField, type HtmlForm } from "../../coding-agent/src/tools/html-form/parse";
import type { Question } from "./session";

type FormValues = Record<string, string | number | string[]>;
export type Reply = { value: string } | { confirmed: boolean } | { data: FormValues } | { cancelled: true };

function Field({ field, index }: { field: FormField; index: number }) {
	const name = "field-" + index;
	const label = spansText(field.label);
	if (field.kind === "text") {
		const props = {
			name,
			placeholder: field.placeholder,
			required: field.required,
			defaultValue: field.value,
			minLength: field.minLength,
			maxLength: field.maxLength,
		};
		const type = ["email", "number", "url", "password", "date", "range"].includes(field.type) ? field.type : "text";
		return (
			<label>
				{label}
				{field.multiline ? (
					<textarea {...props} />
				) : (
					<input {...props} type={type} min={field.min} max={field.max} />
				)}
			</label>
		);
	}
	const type = field.multi ? "checkbox" : "radio";
	return (
		<fieldset>
			<legend>{label}</legend>
			{field.options.map((o, i) => (
				<label key={i}>
					<input
						name={name}
						value={i}
						type={type}
						defaultChecked={o.checked}
						disabled={o.disabled}
						required={field.required && !field.multi}
					/>
					{spansText(o.label)}
				</label>
			))}
			{field.other && (
				<label>
					<input name={name} value="other" type={type} />
					其他
					<input name={name + "-other"} type="text" placeholder="补充说明" />
				</label>
			)}
		</fieldset>
	);
}

function values(form: HtmlForm, input: FormData): FormValues {
	const data: FormValues = Object.fromEntries(form.hidden);
	form.fields.forEach((field, index) => {
		const key = "field-" + index;
		const choices = input.getAll(key).map(String);
		if (field.kind === "choice") {
			const selected = choices.map(i =>
				i === "other" ? String(input.get(key + "-other") ?? "") : field.options[Number(i)].value,
			);
			if (field.required && !selected.length) throw new Error("请完成必选项");
			if (field.multi && field.options.length > 1) data[field.name] = selected;
			else if (selected.length) data[field.name] = selected[0];
		} else if (field.type === "number" || field.type === "range") {
			if (choices[0]) data[field.name] = Number(choices[0]);
		} else data[field.name] = choices[0] ?? "";
	});
	return data;
}

export function Dialog({ request, reply }: { request: Question; reply: (response: Reply) => void }) {
	const [error, setError] = useState("");
	const form = useMemo(() => {
		if (!request.html) return;
		try {
			return parseHtmlForm(request.html);
		} catch {
			return;
		}
	}, [request.html]);
	const { method, title, message, approval } = request;
	return (
		<section className="dialog" aria-label="待处理请求">
			<strong>{approval ? "需要你的授权" : "请确认"}</strong>
			<p>{title}</p>
			{message && <p>{message}</p>}
			{method === "select" &&
				request.options?.map((value, index) => (
					<button className="option" key={index} onClick={() => reply({ value })}>
						{value}
						<small>{request.optionDetails?.[index]?.description}</small>
					</button>
				))}
			{method === "confirm" && (
				<>
					<button onClick={() => reply({ confirmed: true })}>确认</button>
					<button onClick={() => reply({ confirmed: false })}>拒绝</button>
				</>
			)}
			{(method === "input" || method === "editor") && (
				<form
					onSubmit={e => {
						e.preventDefault();
						reply({ value: String(new FormData(e.currentTarget).get("value") ?? "") });
					}}
				>
					{method === "editor" ? (
						<textarea name="value" defaultValue={request.prefill} />
					) : (
						<input
							type={request.secret ? "password" : "text"}
							name="value"
							autoComplete="off"
							placeholder={request.placeholder}
						/>
					)}
					<button className="primary">提交</button>
				</form>
			)}
			{method === "form" &&
				(form && !form.cards.length ? (
					<form
						onSubmit={e => {
							e.preventDefault();
							try {
								reply({ data: values(form, new FormData(e.currentTarget)) });
							} catch {
								setError("请检查必填项");
							}
						}}
					>
						{form.sections.map((section, s) => (
							<div key={s}>
								<b>{spansText(section.title)}</b>
								{section.blocks.map((block, i) => {
									if (block.kind === "field")
										return <Field key={i} field={block.field} index={form.fields.indexOf(block.field)} />;
									if (block.kind === "text") return <p key={i}>{spansText(block.spans)}</p>;
									if (block.kind === "pre") return <pre key={i}>{block.text}</pre>;
									if (block.kind === "list")
										return (
											<ul key={i}>
												{block.items.map((item, n) => (
													<li key={n}>{spansText(item)}</li>
												))}
											</ul>
										);
									return <p key={i}>此内容暂不支持预览</p>;
								})}
							</div>
						))}
						{error && <p>{error}</p>}
						<button className="primary">提交</button>
					</form>
				) : (
					<p>暂不支持此表单。取消后可让助手改用文字提问。</p>
				))}
			<button onClick={() => reply({ cancelled: true })}>取消</button>
		</section>
	);
}

export const SITE_TIMEZONE = "Asia/Shanghai";

const shanghaiPartsFormatter = new Intl.DateTimeFormat("en-US", {
	timeZone: SITE_TIMEZONE,
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

export interface ShanghaiDateParts {
	year: number;
	month: number;
	day: number;
	monthStr: string;
	dayStr: string;
	hourStr: string;
	minuteStr: string;
}

export function getShanghaiDateParts(input: Date | string | number): ShanghaiDateParts {
	const date = input instanceof Date ? input : new Date(input);
	const parts = shanghaiPartsFormatter.formatToParts(date);
	let year = 0;
	let monthStr = "01";
	let dayStr = "01";
	let hourStr = "00";
	let minuteStr = "00";

	for (const p of parts) {
		switch (p.type) {
			case "year":
				year = Number(p.value);
				break;
			case "month":
				monthStr = p.value;
				break;
			case "day":
				dayStr = p.value;
				break;
			case "hour":
				hourStr = p.value === "24" ? "00" : p.value;
				break;
			case "minute":
				minuteStr = p.value;
				break;
		}
	}

	return {
		year,
		month: Number(monthStr),
		day: Number(dayStr),
		monthStr,
		dayStr,
		hourStr,
		minuteStr,
	};
}

export function formatShanghaiDateTime(date: Date): string {
	return date.toLocaleString("zh-cn", {
		timeZone: SITE_TIMEZONE,
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

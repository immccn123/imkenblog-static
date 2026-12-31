<script lang="ts">
	import { formatShanghaiDateTime } from "../utils/date";

	export let date: Date;
</script>

<time datetime={date.toISOString()}>
	{formatShanghaiDateTime(date)}
</time>

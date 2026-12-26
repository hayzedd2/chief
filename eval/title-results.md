# Title evaluation

Model: qwen3.5:4b. 25 inputs, three requests per input and variant.
Twenty inputs were non-vague. Validation plus at least one predefined keyword
counts as a pass. Consistency means identical normalized output across all
three requests.

| Variant | Passes | Consistent cases | Median latency |
| --- | --- | --- | --- |
| Plain | 60/60 (100%) | 18/25 | 513 ms |
| Structured | 59/60 (98.3%) | 18/25 | 1077 ms |

Plain is the proposed default. Results reflect one local run. Keyword matching
is a coarse proxy for title quality, and cache warmth and request order can
affect latency. The production queue now uses these functions, with plain as the
default and structured available through `CHIEF_TITLE_VARIANT=structured`.

Run `npm run title:eval` to repeat the evaluation.

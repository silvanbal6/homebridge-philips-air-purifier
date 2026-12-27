// Marks the model of an issue as confirmed in MODELS.md.
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs';

const {issue} = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
// Anyone can write an issue, so take nothing from it except a model that is in the list.
const answer = /### Model\s+(\S+)/.exec(issue.body ?? '')?.[1] ?? issue.title;
const model = /\b(AC\d{4}|AMF\d{3})\b/i.exec(answer)?.[1].toUpperCase();
const list = readFileSync('MODELS.md', 'utf8');
const row = list.split('\n').find(line => model && line.startsWith(`| ${model} |`));
if (!row) {
  console.log(`::error::${model ?? 'The model in this issue'} is not in MODELS.md`);
  process.exit(1);
}
const updated = list.replace(row, row.replace('| No |', '| Yes |'));
writeFileSync('MODELS.md', updated);
appendFileSync(process.env.GITHUB_OUTPUT, `model=${updated === list ? '' : model}\n`);

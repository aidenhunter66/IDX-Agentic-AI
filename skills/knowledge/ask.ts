import { loadKnowledge, ragAnswer } from "../../src/rag.ts";

// Usage: node ask.ts "<question>"   (add --debug to print the retrieved chunks)
const args = process.argv.slice(2);
const debug = args.includes("--debug");
const question = args.filter((a) => a !== "--debug").join(" ");
if (!question) {
  console.error('Usage: node ask.ts [--debug] "<question>"');
  process.exit(1);
}

const index = loadKnowledge();
if (!index) {
  console.error("No knowledge index yet. Run: node skills/knowledge/build-knowledge.ts");
  process.exit(1);
}

const { answer, sources, chunks } = await ragAnswer(question, index);
console.log(answer);
console.log(`\n_Sources: ${sources.join(", ")}_`);
if (debug) {
  for (const c of chunks) console.log(`\n--- ${c.score.toFixed(3)} ${c.source}\n${c.chunk}`);
}

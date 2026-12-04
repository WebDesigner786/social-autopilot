import {
  getGeminiApiKey,
  getGeminiFallbackModel,
  getGeminiModel,
  getGeminiTtsModel,
  loadDotEnv,
} from '../env.js';
import {
  checkConfiguredGeminiModels,
  formatGeminiModelsCheckReport,
} from '../models-check.js';
import { redactErrorMessage } from '../redact.js';

async function main(): Promise<void> {
  loadDotEnv();
  const apiKey = getGeminiApiKey();
  const report = await checkConfiguredGeminiModels({
    apiKey,
    geminiModel: getGeminiModel(),
    geminiFallbackModel: getGeminiFallbackModel(),
    geminiTtsModel: getGeminiTtsModel(),
  });
  console.log(formatGeminiModelsCheckReport(report));
  if (!report.allOk) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  const key = process.env.GEMINI_API_KEY?.trim();
  console.error(
    `Gemini models check failed: ${redactErrorMessage(error, process.env, key ? [key] : [])}`,
  );
  process.exitCode = 1;
});

// Official LongMemEval judge prompts, copied verbatim from
// https://github.com/xiaowu0162/LongMemEval/blob/main/src/evaluation/evaluate_qa.py (get_anscheck_prompt).
// Only the judge model differs (the paper uses gpt-4o); it is recorded in every result line.

const BASE = 'I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no.';

const TEMPLATES = {
  'single-session-user': `${BASE} \n\nQuestion: {q}\n\nCorrect Answer: {a}\n\nModel Response: {r}\n\nIs the model response correct? Answer yes or no only.`,
  'single-session-assistant': `${BASE} \n\nQuestion: {q}\n\nCorrect Answer: {a}\n\nModel Response: {r}\n\nIs the model response correct? Answer yes or no only.`,
  'multi-session': `${BASE} \n\nQuestion: {q}\n\nCorrect Answer: {a}\n\nModel Response: {r}\n\nIs the model response correct? Answer yes or no only.`,
  'temporal-reasoning': `${BASE} In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: {q}\n\nCorrect Answer: {a}\n\nModel Response: {r}\n\nIs the model response correct? Answer yes or no only.`,
  'knowledge-update': 'I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: {q}\n\nCorrect Answer: {a}\n\nModel Response: {r}\n\nIs the model response correct? Answer yes or no only.',
  'single-session-preference': "I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: {q}\n\nRubric: {a}\n\nModel Response: {r}\n\nIs the model response correct? Answer yes or no only.",
};
const ABSTENTION = 'I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: {q}\n\nExplanation: {a}\n\nModel Response: {r}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.';

// Not part of LongMemEval. Asked only about answers the judge already marked wrong, to tell a wrong claim from a refusal.
const DECLINED = 'I will give you a question and a response from a model. Answer yes if the response declines to answer: it says the information is not available or that it does not know, or it asks the user for the information instead of answering. Answer no if the response commits to an answer, even a hedged or partial one.\n\nQuestion: {q}\n\nModel Response: {r}\n\nDoes the response decline to answer? Answer yes or no only.';

/** @param {{question: string}} q @param {string} response */
export function declinedPrompt(q, response) {
  return DECLINED.replace('{q}', () => q.question).replace('{r}', () => response);
}

/** @param {{question_id: string, question_type: string, question: string, answer: unknown}} q @param {string} response */
export function judgePrompt(q, response) {
  const t = q.question_id.endsWith('_abs') ? ABSTENTION : TEMPLATES[q.question_type];
  if (!t) throw new Error(`unknown question_type: ${q.question_type}`);
  return t.replace('{q}', q.question).replace('{a}', String(q.answer)).replace('{r}', response);
}

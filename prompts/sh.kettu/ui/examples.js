// Prompts to start from. One is only added when the user picks it, and is theirs from then on.

const EXAMPLES = {
  en: [
    ['Review my changes', 'review-changes', 'Review the changes that are not committed yet.\n\nLook for bugs first, then for missing error handling, missing tests, and code that is harder to read than it has to be. {{focus?}}\n\nFor each finding give the file and line, what can go wrong, and how you would fix it, the most serious first. Say so when you find nothing. Do not change any files.'],
    ['Find the cause', 'find-cause', 'Something does not work: {{arguments}}\n\nFind the cause before you change anything. Reproduce it if you can, follow the data to where it goes wrong, and show me the evidence. Tell apart what you know and what you assume.\n\nThen explain the cause in two or three sentences and suggest the smallest fix. Wait for my answer before you make it.'],
    ['Plan first', 'plan-first', 'I want this: {{arguments}}\n\nDo not write code yet. Read what matters for it, then give me a plan: what changes and in which files, what could break, how we check that it works, and what you would leave out.\n\nAsk me about anything that would change the plan.'],
    ['Write tests', 'write-tests', 'Write tests for {{what}}.\n\nFollow the way the existing tests are written and use the same tools. Cover the usual case, the edges and what should fail. Test what it does, not how it does it.\n\nRun them, and show me that each one fails when the behavior it covers is broken.'],
    ['Explain this code', 'explain-code', 'Explain {{what}} to someone who knows the language but not this project.\n\nStart with what it is for in one sentence. Then follow one typical call through it, with files and lines. End with what is surprising about it or easy to get wrong.'],
    ['Simplify', 'simplify-code', 'Simplify {{what?}} without changing what it does. If I named nothing, take the changes that are not committed yet.\n\nLook for repeated code, parts nobody uses, needless layers and names that mislead. Make one change at a time and run the tests after each. Leave alone what is only a matter of taste.'],
    ['Hand over', 'hand-over', 'Write a summary with which a new session can go on without asking me anything.\n\nWhat we want, what is done, what is decided and why, what did not work, which files matter, how to run and check it, and what comes next. Give exact paths, commands and error messages. Leave out what no longer matters.'],
  ],
  'zh-CN': [
    ['审查我的改动', 'review-changes', '审查还没有提交的改动。\n\n先找 bug，再看有没有缺少错误处理、缺少测试，以及写得比实际需要更难懂的代码。{{focus?}}\n\n每个问题写明文件和行号、会出什么错、你打算怎么改，最严重的排在前面。没有发现问题就直接说没有。不要修改任何文件。'],
    ['先找原因', 'find-cause', '有个地方不对：{{arguments}}\n\n改动之前先找到原因。能复现就先复现，顺着数据找到出错的位置，并给我看证据。分清哪些是确认的，哪些是推测的。\n\n然后用两三句话说明原因，给出改动最小的修法。等我回复后再动手。'],
    ['先出方案', 'plan-first', '我想做这件事：{{arguments}}\n\n先不要写代码。读完相关的内容后给我一个方案：改什么、改哪些文件、可能影响什么、怎样确认做对了，以及哪些你建议先不做。\n\n会影响方案的问题，请先问我。'],
    ['补测试', 'write-tests', '给 {{what}} 写测试。\n\n沿用现有测试的写法和工具，覆盖正常情况、边界情况和应该失败的情况。测它做到了什么，不要测它是怎么做的。\n\n运行这些测试，并让我看到：把对应的行为改坏后，测试确实会失败。'],
    ['讲解代码', 'explain-code', '讲解 {{what}}，对象是懂这门语言但不了解这个项目的人。\n\n先用一句话说明它的用途，再跟着一次典型的调用走一遍，标出文件和行号。最后说说哪里出乎意料、哪里容易弄错。'],
    ['简化代码', 'simplify-code', '在不改变行为的前提下简化 {{what?}}。如果我没有指明，就处理还没有提交的改动。\n\n找出重复的代码、没人用的部分、不必要的层次和容易误导的命名。一次只改一处，每次改完都运行测试。只关乎个人喜好的地方不用动。'],
    ['交接', 'hand-over', '写一份总结，让新的会话不用再问我就能接着做。\n\n写清楚目标、已经完成的部分、做过的决定和理由、试过但行不通的办法、关键文件、怎样运行和检查，以及下一步。路径、命令和报错信息要准确。已经不重要的内容不用写。'],
  ],
}
/** @param {string} locale */
export const examples = (locale) => (EXAMPLES[locale] ?? EXAMPLES.en).map(([title, command, text]) => ({ title, command, text }))

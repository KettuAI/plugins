Asks two to four models the same question at once, puts their answers side by side, and shows where they agree and where they do not.

What you get

- A button in the message box that asks several models with your draft. The draft stays where it is.
- A button under every message that gives it to other models and asks whether they agree, what is missing and what they would do instead. Good for a plan or a review before you act on it.
- A page and a side pane with the answers next to each other while they are written, how long each took and how many tokens it used.
- A comparison on top: what to take from it, where the answers contradict each other, what all of them say, what to check and how, and which one helps most. The model that writes it does not know who gave which answer. A point counts as agreed only when the words for it are found in every answer.
- Follow-up questions to all of them. Each model sees only its own earlier answers.
- Earlier comparisons, also with @ in a message, so that an agent can work with the result.
- Two tools for agents: ask_other_models gets a second opinion, read_model_answers reads the answers.

Set it up

Add your providers in Kettu's settings, under Model providers. Then open Compare models from Search and choose two to four models. Kettu's lightweight model can be one of them. Under Models you also choose who compares the answers.

In the plugin's settings you can turn the comparison off, keep agents from asking, and write a wish that goes along with every question, such as “Answer briefly”.

What it may do

- Ask models: sends your question, or the message you chose, to the models you chose, and all answers to the one that compares them.
- See your model providers: their names and models, never their keys.
- Add things to messages: the comparisons you pick with @.
- Give agents tools: agents can ask your chosen models, at most 12 times an hour.

Keep in mind

- Every question costs as much as asking each of these models yourself, and the comparison costs a little more.
- The models see only the question. They do not know your project, its files or the session, so put into the question what they need.
- The comparison is written by a model too and can be wrong. It is there to show you where to look.
- A question can have 40,000 characters, one typed on the page 2,000. The comparison reads the first 14,000 characters of each answer. A model that takes longer than five minutes counts as failed, and you can ask it again.
- The last 20 comparisons are kept in the plugin’s storage on the computer Kettu runs on until you delete them.

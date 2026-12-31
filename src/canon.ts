// Every agent's own tool names, as the names the story groups by (ran, changed, read, web, delegated, skill, asked).
const CANON: [RegExp, string][] = [
  [/^(bash|shell|exec|execute|run_?commands?|run_?terminal(_cmd|_command)?|terminal|shell_command|runcommand|execute_?command|process|exec_shell.*|terminal_.*|command)$/i, 'Bash'],
  [/^(write|write_?file|writefile|create|create_?file|write_to_file|fswrite)$/i, 'Write'],
  [/^(edit|edit_?file|editfile|str_?replace(_editor)?|strreplace|replace(_in_file|_file_content)?|apply_?patch|patch|multi_?edit|editor|search_replace|fsreplace)$/i, 'Edit'],
  [/^(read|read_?files?|readfile|view|view_?file|cat|open_?file|fsread)$/i, 'Read'],
  [/^(grep|search|search_?files|search_?codebase|codebase_search|find|ripgrep|rg|grep_search|ripgrep_raw_search|semantic_search(_full)?)$/i, 'Grep'],
  [/^(glob|ls|list|list_?dir(ectory)?|list_?files|glob_file_search|file_search)$/i, 'Glob'],
  [/^(web_?fetch|fetch|fetch_web_content|web_extract|read_url|url_fetch)$/i, 'WebFetch'],
  [/^(web_?search|search_?web|websearch|google_search)$/i, 'WebSearch'],
  [/^(task|agent|spawn_?agent|delegate(_task)?|dispatch_agent|subagent)$/i, 'Agent'],
  [/^(skill|activate_skill|load_skill|skill_.*)$/i, 'Skill'],
  [/^(ask_?(question|user|followup_question)|ask_user_question)$/i, 'AskUserQuestion'],
];
// "edit_file_v2" is edit_file: a tool's version is not another tool
export const canon = (name: string): string => { const n = name.replace(/_v\d+$/i, ''); return CANON.find(([re]) => re.test(n))?.[1] ?? name; };

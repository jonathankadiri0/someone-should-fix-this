const problem = document.querySelector('#problem');

async function showFirstProblem() {
  try {
    const response = await fetch('problems.json');
    if (!response.ok) throw new Error('Could not load problems');
    const problems = await response.json();
    problem.textContent = problems[0] ?? 'No problems yet.';
  } catch {
    problem.textContent = 'Could not load problems.';
  }
}

showFirstProblem();

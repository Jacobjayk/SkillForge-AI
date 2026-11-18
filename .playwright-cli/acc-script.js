async (page) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const consoleErrors = [];
  const pageErrors = [];
  const apiLog = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.url().includes('/api/')) {
      apiLog.push({
        url: res.url().replace('http://localhost:3000', ''),
        status: res.status(),
      });
    }
  });

  // Start from clean seed state
  await page.request.post('http://localhost:3000/api/workspace/reset');
  await page.goto('http://localhost:3000', { waitUntil: 'domcontentloaded' });
  await page.locator('nav[aria-label="Primary navigation"]').getByRole('button', { name: 'Paths', exact: true }).waitFor({ state: 'visible', timeout: 15000 });

  // =========================================================
  // 1. ZERO-PATH ONBOARDING
  // =========================================================
  await page.locator('nav[aria-label="Primary navigation"]').getByRole('button', { name: 'Paths', exact: true }).click();
  await page.waitForSelector('h1:has-text("Learning Paths")');
  await page.locator('button[aria-label^="Delete learning path"]').first().click();
  await page.waitForSelector('text=No learning paths match this filter.');

  await page.locator('nav[aria-label="Primary navigation"]').getByRole('button', { name: 'Home', exact: true }).click();
  await page.waitForSelector('h2:has-text("Start Your First Learning Path")');

  const continueBtns = await page.getByRole('button', { name: 'Continue Learning' }).count();
  const progressBars = await page.locator('[role="progressbar"]').count();
  const dueBadges = await page.getByRole('button', { name: /Due/ }).count();
  const mainTextEmpty = await page.locator('main').innerText();
  await page.screenshot({ path: '.playwright-cli/acc-1-zero-dashboard.png', animations: 'disabled', timeout: 60000 });

  // Create Learning Path opens Architect modal
  await page.getByRole('button', { name: 'Create Learning Path' }).click();
  await page.waitForSelector('[role="dialog"] >> text=AI Learning Path Architect');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached' });

  // Explore Subjects navigates cleanly
  await page.getByRole('button', { name: 'Explore Subjects' }).click();
  await page.waitForSelector('h1:has-text("Explore Subjects")');
  await page.waitForSelector('h2:has-text("Applied Linear Algebra & Probability")');

  console.log(
    'TASK_1_ZERO_PATH:',
    JSON.stringify({
      onboardingVisible: true,
      continueBtns,
      progressBars,
      dueBadges,
      hasMisleadingStats:
        mainTextEmpty.includes('Skills verified') ||
        mainTextEmpty.includes('Quizzes passed'),
      consoleErrorsSoFar: consoleErrors.length,
    })
  );

  // =========================================================
  // 3. GENERATE CONCEPTUAL / MATHEMATICAL PATH VIA GEMINI
  // =========================================================
  const mathCard = page
    .locator('.grid > div')
    .filter({ has: page.locator('h2:has-text("Applied Linear Algebra & Probability")') })
    .first();
  await mathCard.getByRole('button', { name: 'Tailor This Path' }).click();
  await page.waitForSelector('[role="dialog"] >> text=AI Learning Path Architect');
  await page.getByRole('button', { name: 'Begin Diagnostic' }).click();

  // Wait for first diagnostic turn from Gemini
  await page.waitForSelector('text=Captured Diagnostic Profile', { timeout: 90000 });

  // Reply once with concrete evidence so calibration completes cleanly
  const replyInput = page.locator('#diagnostic-reply-input');
  if ((await replyInput.count()) > 0) {
    await replyInput.fill(
      'I know high-school algebra and systems of two linear equations, have 6 hours per week, and want pure conceptual and mathematical intuition for vectors, matrices, eigenvalues, and Bayes theorem without coding.'
    );
    await page.getByRole('button', { name: 'Send diagnostic reply' }).click();
    await page.waitForSelector('text=Analyzing your background', { state: 'visible', timeout: 5000 }).catch(() => {});
    await page.waitForSelector('text=Analyzing your background', { state: 'detached', timeout: 90000 });
  }

  // Click Generate Curriculum button (either "Generate Curriculum" or "Generate Curriculum Now")
  const genBtn = page.locator('[role="dialog"] button:has-text("Generate Curriculum")');
  await genBtn.waitFor({ state: 'visible', timeout: 30000 });
  await genBtn.click();

  await page.waitForSelector('button:has-text("Approve & Activate Path")', { timeout: 180000 });
  await page.getByRole('button', { name: 'Approve & Activate Path' }).click();

  // Classroom opens automatically on the newly approved path
  await page.waitForSelector('article h1', { timeout: 30000 });

  const wsResp = await page.request.get('http://localhost:3000/api/workspace');
  const wsJson = await wsResp.json();
  const activePath = wsJson.learningPaths.find((p) => p.status === 'active') || wsJson.learningPaths[0];
  const allLessons = activePath.milestones.flatMap((ms) =>
    ms.modules.flatMap((mod) =>
      mod.lessons.map((l) => ({
        modId: mod.id,
        modTitle: mod.title,
        id: l.id,
        title: l.title,
        format: l.format,
        codeCount: l.codeExamples.length,
        nodeCount: l.diagram?.nodes?.length || 0,
        edgeCount: l.diagram?.edges?.length || 0,
      }))
    )
  );

  // Navigate to conceptual lesson if Lesson 1 isn't conceptual_and_mathematical
  const conceptualLesson = allLessons.find((l) => l.format === 'conceptual_and_mathematical');
  if (conceptualLesson) {
    const curTitle = (await page.locator('article h1').innerText()).trim();
    if (curTitle !== conceptualLesson.title.trim()) {
      await page
        .locator('aside[aria-label="Course outline"] button', {
          hasText: conceptualLesson.title,
        })
        .first()
        .click();
      await page.waitForFunction(
        (expected) => document.querySelector('article h1')?.textContent?.trim() === expected,
        conceptualLesson.title.trim()
      );
    }
  }

  const shownH1 = (await page.locator('article h1').innerText()).trim();
  const lessonSectionTabsCount = await page
    .locator('[role="tablist"][aria-label="Lesson sections"]')
    .count();
  const hasWhyMatters = await page.locator('h2:has-text("Why This Matters")').count();
  const hasCoreConcept = await page.locator('h2:has-text("Core Concept")').count();
  const hasPracticeSection = await page.locator('h2:has-text("Guided Practice")').count();
  const hasKeyTakeaway = await page.locator('h2:has-text("Key Takeaway")').count();
  const hasFlowDiagram = await page.locator('text=Flow Sequence').count();
  await page.screenshot({ path: '.playwright-cli/acc-3-conceptual-classroom.png', animations: 'disabled', timeout: 30000 });
  await page.locator('footer').scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  await page.screenshot({ path: '.playwright-cli/acc-3-conceptual-bottom.png', animations: 'disabled', timeout: 30000 });

  console.log(
    'TASK_3_CONCEPTUAL:',
    JSON.stringify({
      generatedPathTitle: activePath.title,
      generatedSubject: activePath.subject,
      lessonSummary: allLessons,
      inspectedLessonTitle: shownH1,
      lessonSectionTabsCount,
      continuousSectionsVisible: {
        hasWhyMatters,
        hasCoreConcept,
        hasPracticeSection,
        hasKeyTakeaway,
        hasFlowDiagram,
      },
    })
  );

  // Test Lesson Completion + Next Lesson button regression
  await page.getByRole('button', { name: 'Mark Lesson Complete' }).click();
  await page.waitForSelector('button:has-text("Lesson Completed")');
  const nextBtn = page.locator('footer button', { hasText: /^Next:/ });
  const hasNextBtn = (await nextBtn.count()) > 0;
  let nextLessonLoadedTitle = null;
  if (hasNextBtn) {
    await nextBtn.click();
    await page.waitForTimeout(300);
    nextLessonLoadedTitle = (await page.locator('article h1').innerText()).trim();
  }

  // =========================================================
  // 2. LIVE AI MENTOR INTERACTION (REAL GEMINI + LOADING + ERROR HANDLING)
  // =========================================================
  await page.locator('nav[aria-label="Primary navigation"]').getByRole('button', { name: 'AI Mentor', exact: true }).click();
  await page.waitForSelector('h1:has-text("AI Mentor")');
  const mentorContextText = await page.locator('p:has-text("Context:")').innerText();
  const hasEmptyStarterPrompts = await page.locator('h2:has-text("Start a Conversation")').count();

  const sendBtn = page.getByRole('button', { name: 'Send', exact: true });
  const sendDisabledWhenEmpty = await sendBtn.isDisabled();

  await page
    .locator('#mentor-message-input')
    .fill(
      'Explain conceptually why an eigenvector only gets scaled when a linear transformation matrix is applied to it.'
    );
  await sendBtn.click();

  const sawLoading = await page
    .waitForSelector('text=Thinking through your question...', { timeout: 5000 })
    .then(() => true)
    .catch(() => false);

  await page.waitForSelector('text=Thinking through your question...', {
    state: 'detached',
    timeout: 90000,
  });

  const tutorHeadings = await page.locator('div:text-matches("^Tutor ·")').count();
  const lastReplyContainer = page.locator('div:text-matches("^Tutor ·")').locator('..').last();
  const lastReplyText = (await lastReplyContainer.innerText()).trim();
  await page.screenshot({ path: '.playwright-cli/acc-2-live-mentor.png', animations: 'disabled', timeout: 60000 });

  // Test genuine backend error banner in MentorView: delete path via API, then send with stale selectedPathId
  await page.request.delete(`http://localhost:3000/api/paths/${activePath.id}`);
  await page.locator('#mentor-message-input').fill('Quick follow-up question');
  await sendBtn.click();
  await page.waitForSelector('[role="alert"]', { timeout: 15000 });
  const mentorErrorAlertText = await page.locator('[role="alert"]').innerText();

  console.log(
    'TASK_2_LIVE_MENTOR:',
    JSON.stringify({
      mentorContextText,
      hasEmptyStarterPrompts,
      sendDisabledWhenEmpty,
      sawLoading,
      tutorHeadings,
      replyLength: lastReplyText.length,
      replyPreview: lastReplyText.slice(0, 260),
      mentorErrorAlertText,
    })
  );

  // Restore clean seed workspace to verify Task 4 Desktop Progress + Mobile Layout Regression
  await page.request.post('http://localhost:3000/api/workspace/reset');
  await page.goto('http://localhost:3000', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Continue Learning' }).waitFor({ state: 'visible', timeout: 15000 });

  // Toggle first incomplete lesson in Classroom and check Home progress updates
  await page.getByRole('button', { name: 'Continue Learning' }).click();
  await page.waitForSelector('article h1');
  await page.getByRole('button', { name: 'Mark Lesson Complete' }).click();
  await page.waitForSelector('button:has-text("Lesson Completed")');
  await page.locator('nav[aria-label="Primary navigation"]').getByRole('button', { name: 'Home', exact: true }).click();
  await page.waitForSelector('section[aria-label="Continue learning"]');
  const updatedDashText = await page.locator('section[aria-label="Continue learning"]').innerText();

  // Mobile 390x844 overflow check across key views
  await page.setViewportSize({ width: 390, height: 844 });
  const mobileChecks = {};
  for (const nav of ['Home', 'Classroom', 'AI Mentor', 'Progress']) {
    if (nav !== 'Home') {
      await page.getByRole('button', { name: 'Open navigation menu' }).click();
      await page
        .locator('[role="dialog"][aria-label="Navigation menu"]')
        .getByRole('button', { name: nav })
        .click();
      await page.waitForTimeout(200);
    }
    mobileChecks[nav] = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }));
  }

  console.log(
    'TASK_4_REGRESSION:',
    JSON.stringify({
      nextLessonLoadedTitle,
      updatedDashHasTwoOfFour: updatedDashText.includes('2/4 lessons'),
      mobileChecks,
      consoleErrors,
      pageErrors,
      apiStatuses: apiLog.slice(-15),
    })
  );

  // Final reset back to clean seed state
  await page.request.post('http://localhost:3000/api/workspace/reset');
}

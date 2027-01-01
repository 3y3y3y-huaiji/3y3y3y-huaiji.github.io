import { test, expect } from '@playwright/test';

import { trackPageErrors } from './helpers.js';

test('文章页或关于页渲染、SEO 元数据与图片资源正常', async ({ page }) => {
    const assertNoErrors = trackPageErrors(page);

    await page.goto('/posts/');
    await expect(page.locator('link[rel="alternate"][type="application/rss+xml"]')).toHaveCount(1);
    const postLinks = page.locator('main#content h3 a');
    if ((await postLinks.count()) > 0) {
        await postLinks.first().click();
        await expect(page).toHaveURL(/\/\d{4}\/\d{2}\/\d{2}\/.+\/$/);
    } else {
        await page.goto('/about/');
        await expect(page).toHaveURL(/\/about\/$/);
    }

    await expect(page.locator('main#content h1').first()).toBeVisible();
    await expect(page.locator('main#content .content').first()).toBeVisible();

    const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
    expect(canonical).toBeTruthy();

    const description = await page
        .locator('meta[name="Description"], meta[name="description"]')
        .first()
        .getAttribute('content');
    expect(description && description.trim().length).toBeGreaterThan(0);

    const brokenImages = await page.evaluate(() =>
        Array.from(document.querySelectorAll('img'))
            .filter((img) => img.complete && img.naturalWidth === 0)
            .map((img) => img.src),
    );
    expect(brokenImages).toEqual([]);

    assertNoErrors();
});

test('桌面端文章页侧栏标签不折行、短行内代码不断行且无横向溢出', async ({ page }) => {
    const assertNoErrors = trackPageErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto('/posts/');
    const postLinks = page.locator('main#content h3 a');
    const postCount = await postLinks.count();
    expect(postCount).toBeGreaterThan(0);

    const targetUrls: string[] = [];
    for (let i = 0; i < Math.min(postCount, 3); i++) {
        const href = await postLinks.nth(i).getAttribute('href');
        if (href) targetUrls.push(href);
    }

    for (const url of targetUrls) {
        await page.goto(url);
        await expect(page.locator('main#content .content').first()).toBeVisible();

        const layoutIssues = await page.evaluate(() => {
            const issues: string[] = [];

            if (document.documentElement.scrollWidth > window.innerWidth) {
                issues.push(`page horizontal overflow: ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
            }

            const toc = document.querySelector<HTMLElement>('nav.hextra-toc');
            if (toc && toc.getBoundingClientRect().width > 0) {
                const tocRect = toc.getBoundingClientRect();
                const tagRow = toc.querySelector<HTMLElement>('div:has(> div > a[href*="/tags/"])');
                if (tagRow) {
                    const label = tagRow.firstElementChild as HTMLElement | null;
                    if (label) {
                        const rect = label.getBoundingClientRect();
                        const lineHeight = Number.parseFloat(getComputedStyle(label).lineHeight) || 18;
                        if (rect.height > lineHeight * 1.5) {
                            issues.push(`toc tag label wrapped vertically: height=${rect.height}, lh=${lineHeight}`);
                        }
                    }

                    const tagLinks = tagRow.querySelectorAll<HTMLElement>('a[href*="/tags/"]');
                    for (const link of tagLinks) {
                        const linkRect = link.getBoundingClientRect();
                        if (linkRect.right > tocRect.right + 2) {
                            issues.push(
                                `toc tag overflow: "${link.textContent?.trim()}" right=${linkRect.right} > ${tocRect.right}`,
                            );
                        }
                    }
                }
            }

            const inlineCodes = document.querySelectorAll<HTMLElement>('.content p code, .content li code');
            for (const code of inlineCodes) {
                const text = code.textContent?.trim() ?? '';
                if (text.length > 0 && text.length <= 24 && code.getClientRects().length > 1) {
                    issues.push(`short inline code split across lines: "${text}"`);
                }
            }

            const fnRefs = document.querySelectorAll<HTMLElement>('sup[id^="fnref:"]');
            for (let i = 0; i < fnRefs.length - 1; i++) {
                const cur = fnRefs[i];
                const next = fnRefs[i + 1];
                if (cur && next && cur.nextElementSibling === next) {
                    const curRect = cur.getBoundingClientRect();
                    const nextRect = next.getBoundingClientRect();
                    if (Math.abs(curRect.top - nextRect.top) < 4 && nextRect.left <= curRect.right) {
                        issues.push(`adjacent footnotes collided: ${cur.id} and ${next.id}`);
                    }
                }
            }

            return issues;
        });

        expect(layoutIssues, `Layout issues on ${url}`).toEqual([]);
    }

    assertNoErrors();
});

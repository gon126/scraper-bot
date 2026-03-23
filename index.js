const puppeteer = require('puppeteer');
const fs = require('fs');

async function scrapeEbay(searchTerm) {
  const browser = await puppeteer.launch({
    headless: false,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const allListings = [];
  let pageNum = 1;
  let hasMorePages = true;

  try {
    const page = await browser.newPage();

    // Set user agent to avoid detection
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

    while (hasMorePages && pageNum <= 3) { // Limit to 3 pages for testing
      console.log(`\n=== Scraping eBay page ${pageNum} ===`);

      // Construct URL for current page
      const url = pageNum === 1
        ? `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(searchTerm)}`
        : `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(searchTerm)}&_pgn=${pageNum}`;

      console.log(`Navigating to: ${url}`);

      // Navigate with retry logic
      let retries = 3;
      while (retries > 0) {
        try {
          await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });
          // Wait for page to stabilize
          await new Promise(resolve => setTimeout(resolve, 2000));
          break;
        } catch (error) {
          console.log(`Navigation failed, retries left: ${retries - 1}`);
          retries--;
          if (retries === 0) throw error;
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }

      // Wait for content to load
      await new Promise(resolve => setTimeout(resolve, 3000));

      // Debug: Check page content
      let pageTitle;
      try {
        pageTitle = await page.title();
        console.log(`Page title: ${pageTitle}`);
      } catch (error) {
        console.log('Could not get page title:', error.message);
        pageTitle = 'Unknown';
      }

      // Get all possible item selectors
      let allSelectors;
      try {
        allSelectors = await page.evaluate(() => {
          const selectors = [
            'div.s-item',
            '.s-item',
            '[data-item-id]',
            '.item',
            '.listing-item',
            '.sresult',
            '.lvresult',
            '.list-item',
            '[class*="item"]',
            'li.s-item',
            '.srp-results .s-item',
            '.s-item__wrapper'
          ];

          const results = {};
          selectors.forEach(selector => {
            const elements = document.querySelectorAll(selector);
            results[selector] = elements.length;
          });

          // Also check for any divs that might contain product info
          const allDivs = document.querySelectorAll('div');
          let productLikeDivs = 0;
          allDivs.forEach(div => {
            if (div.querySelector('a') && div.textContent.includes('$')) {
              productLikeDivs++;
            }
          });

          results['product-like-divs'] = productLikeDivs;

          // Check for any elements with item IDs
          const itemIdElements = document.querySelectorAll('[data-item-id]');
          results['data-item-id-elements'] = itemIdElements.length;

          return results;
        });
      } catch (error) {
        console.log('Error getting selectors:', error.message);
        allSelectors = { error: 'Could not evaluate page' };
      }

      console.log('Selector counts:', allSelectors);

      // Check if there's any content
      const hasAnyContent = allSelectors['[class*="item"]'] > 0 || allSelectors['product-like-divs'] > 0;
      if (!hasAnyContent) {
        console.log('No recognizable item selectors found');
        break;
      }

      // Scroll to load more items
      await page.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight / 2);
      });
      await new Promise(resolve => setTimeout(resolve, 2000));

      await page.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
      });
      await new Promise(resolve => setTimeout(resolve, 2000));

      // Extract listings from current page using direct link approach
      let pageListings = [];
      try {
        pageListings = await page.evaluate(() => {
          const items = [];

          // Find all eBay item links directly
          const itemLinks = document.querySelectorAll('a[href*="ebay.com/itm"]');
          console.log(`Found ${itemLinks.length} eBay item links`);

          itemLinks.forEach((link, index) => {
            try {
              // Get the link and title
              const itemUrl = link.href;
              const title = link.textContent?.trim() ||
                           link.getAttribute('title') ||
                           link.querySelector('span')?.textContent?.trim() || 'N/A';

              // Find price - look in nearby elements
              let price = 'N/A';
              let currentElement = link;

              // Search parent elements for price
              for (let i = 0; i < 10 && currentElement; i++) {
                const textContent = currentElement.textContent || '';
                const priceMatch = textContent.match(/\$[\d,]+\.?\d*/);
                if (priceMatch && !textContent.includes('was') && !textContent.includes('Was')) {
                  price = priceMatch[0];
                  break;
                }
                currentElement = currentElement.parentElement;
              }

              // Find image
              let imageUrl = 'N/A';
              currentElement = link;
              for (let i = 0; i < 10 && currentElement; i++) {
                const img = currentElement.querySelector('img');
                if (img && img.src) {
                  imageUrl = img.src;
                  break;
                }
                currentElement = currentElement.parentElement;
              }

              // Only add if we have basic info
              if (title !== 'N/A' && title.length > 3 && itemUrl.includes('ebay.com/itm')) {
                items.push({
                  id: index + 1,
                  name: title.substring(0, 100),
                  price: price,
                  link: itemUrl,
                  imageUrl: imageUrl,
                  site: 'eBay',
                  currency: 'USD'
                });
              }
            } catch (error) {
              // Skip problematic links
            }
          });

          console.log(`Extracted ${items.length} valid items`);
          return items;
        });
      } catch (error) {
        console.error('Error during page evaluation:', error);
        pageListings = [];
      }

      console.log(`Found ${pageListings.length} items on eBay page ${pageNum}`);
      allListings.push(...pageListings);

      // Check if there's a next page
      const nextPageExists = await page.$('.pagination__next');
      const nextPageLink = await page.$('a[aria-label="Next page"]');
      hasMorePages = !!(nextPageExists || nextPageLink) && pageListings.length > 0;

      if (!hasMorePages) {
        console.log('No more eBay pages available');
        break;
      }

      pageNum++;
      await new Promise(resolve => setTimeout(resolve, 2000)); // Be respectful to the server
    }

    await browser.close();
    return allListings;

  } catch (error) {
    console.error('eBay scraping failed:', error);
    await browser.close();
    return [];
  }
}

async function scrapeAmazon(searchTerm) {
  const browser = await puppeteer.launch({
    headless: false,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const allListings = [];

  try {
    const page = await browser.newPage();

    // Set user agent to avoid detection
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

    // Navigate to Amazon search
    const url = `https://www.amazon.com/s?k=${encodeURIComponent(searchTerm)}`;
    console.log(`\n🔍 Searching Amazon for: "${searchTerm}"`);
    console.log(`Navigating to: ${url}`);

    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });

    // Wait for content to load
    await new Promise(resolve => setTimeout(resolve, 3000));

    // Extract listings from Amazon
    const pageListings = await page.evaluate(() => {
      const items = [];

      // Amazon selectors - look for product cards
      const productSelectors = [
        '.s-result-item',
        '[data-asin]',
        '.a-section',
        '.sg-col-inner'
      ];

      let foundElements = [];
      for (const selector of productSelectors) {
        const elements = document.querySelectorAll(selector);
        if (elements.length > 0) {
          foundElements = Array.from(elements);
          break;
        }
      }

      console.log(`Found ${foundElements.length} potential Amazon items`);

      foundElements.forEach((item, index) => {
        try {
          // Get title
          const titleElement = item.querySelector('h2 a') ||
                              item.querySelector('.a-text-normal') ||
                              item.querySelector('a.a-link-normal span') ||
                              item.querySelector('[data-cy="title-recipe"]');
          const title = titleElement?.textContent?.trim() ||
                       titleElement?.getAttribute('title') ||
                       'N/A';

          // Get price
          let price = 'N/A';
          const priceElement = item.querySelector('.a-price .a-offscreen') ||
                              item.querySelector('.a-price-whole') ||
                              item.querySelector('.a-color-price');

          if (priceElement) {
            price = priceElement.textContent?.trim() || 'N/A';
          }

          // If no price found, search in text
          if (price === 'N/A') {
            const text = item.textContent;
            const priceMatch = text.match(/\$\s*[\d,]+\.?\d*/);
            if (priceMatch) {
              price = priceMatch[0];
            }
          }

          // Get link
          const linkElement = item.querySelector('h2 a') ||
                             item.querySelector('a.a-link-normal');
          const link = linkElement?.href ? `https://www.amazon.com${linkElement.href}` : 'N/A';

          // Get image
          const imageElement = item.querySelector('img');
          const imageUrl = imageElement?.src || 'N/A';

          // Only add if we have basic info
          if (title !== 'N/A' && title.length > 3 && title.length < 200) {
            items.push({
              id: index + 1,
              name: title.substring(0, 100),
              price: price,
              link: link,
              imageUrl: imageUrl,
              site: 'Amazon',
              currency: 'USD'
            });
          }
        } catch (error) {
          // Skip problematic items
        }
      });

      return items;
    });

    console.log(`📦 Found ${pageListings.length} items on Amazon`);
    allListings.push(...pageListings);

    await browser.close();
    return allListings;

  } catch (error) {
    console.error('❌ Amazon scraping failed:', error);
    await browser.close();
    return [];
  }
}

async function scrapeDhgate(searchTerm) {
  const browser = await puppeteer.launch({
    headless: false,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const allListings = [];

  try {
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

    const url = `https://www.dhgate.com/wholesale/search.do?searchkey=${encodeURIComponent(searchTerm)}`;
    console.log(`\n🔍 Searching DHgate for: "${searchTerm}"`);
    console.log(`Navigating to: ${url}`);

    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise(resolve => setTimeout(resolve, 3000));

    const pageListings = await page.evaluate(() => {
      const items = [];
      const cards = document.querySelectorAll('.product-list-item, .product-item, [data-product-id]');
      cards.forEach((card, index) => {
        try {
          const title = card.querySelector('.product-title, .title, a')?.textContent?.trim() ||
                       card.querySelector('a')?.getAttribute('title') || 'N/A';
          let price = card.querySelector('.price, .product-price, .price-current')?.textContent?.trim() || 'N/A';
          if (price === 'N/A') {
            const alt = card.textContent.match(/\$\s*[\d,]+\.?\d*/);
            if (alt) price = alt[0];
          }
          const linkElement = card.querySelector('a');
          const link = linkElement?.href || 'N/A';
          const imageUrl = card.querySelector('img')?.src || 'N/A';
          if (title !== 'N/A' && title.length > 3) {
            items.push({ id: index + 1, name: title.substring(0,100), price, link, imageUrl, site: 'DHgate', currency: 'USD' });
          }
        } catch (error) {}
      });
      return items;
    });

    console.log(`📦 Found ${pageListings.length} items on DHgate`);
    allListings.push(...pageListings);

    await browser.close();
    return allListings;
  } catch (error) {
    console.error('❌ DHgate scraping failed:', error);
    await browser.close();
    return [];
  }
}

async function scrapeAliExpress(searchTerm) {
  const browser = await puppeteer.launch({
    headless: false,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const allListings = [];

  try {
    const page = await browser.newPage();
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

    const url = `https://he.aliexpress.com/wholesale?SearchText=${encodeURIComponent(searchTerm)}`;
    console.log(`\n🔍 Searching AliExpress for: "${searchTerm}"`);
    console.log(`Navigating to: ${url}`);

    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise(resolve => setTimeout(resolve, 3000));

    const pageListings = await page.evaluate(() => {
      const items = [];
      const cards = document.querySelectorAll('.list-item, ._3t7zg');
      cards.forEach((card, index) => {
        try {
          const title = card.querySelector('.item-title, .411f')?.textContent?.trim() || card.querySelector('a')?.textContent?.trim() || 'N/A';
          let price = card.querySelector('.price-current, .mGXnE, ._12Ake')?.textContent?.trim() || 'N/A';
          if (price === 'N/A') {
            const alt = card.textContent.match(/\$\s*[\d,]+\.?\d*/);
            if (alt) price = alt[0];
          }
          const linkElement = card.querySelector('a');
          const link = linkElement?.href || 'N/A';
          const imageUrl = card.querySelector('img')?.src || 'N/A';
          if (title !== 'N/A' && title.length > 3) {
            items.push({ id: index + 1, name: title.substring(0,100), price, link, imageUrl, site: 'AliExpress', currency: 'USD' });
          }
        } catch (error) {}
      });
      return items;
    });

    console.log(`📦 Found ${pageListings.length} items on AliExpress`);
    allListings.push(...pageListings);

    await browser.close();
    return allListings;
  } catch (error) {
    console.error('❌ AliExpress scraping failed:', error);
    await browser.close();
    return [];
  }
}

async function main() {
  try {
    // Get user input for search term
    const readline = require('readline');
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });

    const searchTerm = await new Promise((resolve) => {
      rl.question('🔍 What would you like to search for? (e.g., "iPhone 15", "bicycle", "camera"): ', (answer) => {
        rl.close();
        resolve(answer.trim());
      });
    });

    if (!searchTerm) {
      console.log('❌ No search term provided. Exiting...');
      return;
    }

    console.log(`\n🚀 Starting price comparison for: "${searchTerm}"`);
    console.log('⏳ This may take a while as we search eBay, Amazon, DHgate, and AliExpress...\n');

    // Scrape all sites in parallel
    const [ebayResults, amazonResults, dhgateResults, aliExpressResults] = await Promise.all([
      scrapeEbay(searchTerm),
      scrapeAmazon(searchTerm),
      scrapeDhgate(searchTerm),
      scrapeAliExpress(searchTerm)
    ]);

    const allResults = [...ebayResults, ...amazonResults, ...dhgateResults, ...aliExpressResults];

    // Save results to file
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `price_comparison_${searchTerm.replace(/\s+/g, '_')}_${timestamp}.json`;

    fs.writeFileSync(filename, JSON.stringify({
      searchTerm: searchTerm,
      totalItems: allResults.length,
      ebayItems: ebayResults.length,
      amazonItems: amazonResults.length,
      dhgateItems: dhgateResults.length,
      aliExpressItems: aliExpressResults.length,
      scrapedAt: new Date().toISOString(),
      items: allResults
    }, null, 2));

    // Print results to console
    console.log('\n' + '='.repeat(80));
    console.log('📊 PRICE COMPARISON RESULTS');
    console.log('='.repeat(80));
    console.log(`🔍 Search term: "${searchTerm}"`);
    console.log(`📦 Total items found: ${allResults.length}`);
    console.log(`🛒 eBay items: ${ebayResults.length}`);
    console.log(`📦 Amazon items: ${amazonResults.length}`);
    console.log(`📦 DHgate items: ${dhgateResults.length}`);
    console.log(`📦 AliExpress items: ${aliExpressResults.length}`);
    console.log(`💾 Data saved to: ${filename}`);
    console.log('='.repeat(80));

    // Show eBay results
    if (ebayResults.length > 0) {
      console.log('\n🛒 EBAY RESULTS:');
      console.log('-'.repeat(50));

      ebayResults.slice(0, 5).forEach((item, index) => {
        console.log(`${(index + 1).toString().padStart(2)}. ${item.name}`);
        console.log(`    💰 Price: ${item.price}`);
        console.log(`    🔗 Link: ${item.link}`);
        console.log('');
      });

      if (ebayResults.length > 5) {
        console.log(`... and ${ebayResults.length - 5} more eBay items`);
      }
    } else {
      console.log('\n🛒 No eBay results found');
    }

    // Show Amazon results
    if (amazonResults.length > 0) {
      console.log('\n📦 AMAZON RESULTS:');
      console.log('-'.repeat(50));

      amazonResults.slice(0, 5).forEach((item, index) => {
        console.log(`${(index + 1).toString().padStart(2)}. ${item.name}`);
        console.log(`    💰 Price: ${item.price}`);
        console.log(`    🔗 Link: ${item.link}`);
        console.log('');
      });

      if (amazonResults.length > 5) {
        console.log(`... and ${amazonResults.length - 5} more Amazon items`);
      }
    } else {
      console.log('\n📦 No Amazon results found');
    }

    // Show DHgate results
    if (dhgateResults.length > 0) {
      console.log('\n📦 DHGATE RESULTS:');
      console.log('-'.repeat(50));

      dhgateResults.slice(0, 5).forEach((item, index) => {
        console.log(`${(index + 1).toString().padStart(2)}. ${item.name}`);
        console.log(`    💰 Price: ${item.price}`);
        console.log(`    🔗 Link: ${item.link}`);
        console.log('');
      });

      if (dhgateResults.length > 5) {
        console.log(`... and ${dhgateResults.length - 5} more DHgate items`);
      }
    } else {
      console.log('\n📦 No DHgate results found');
    }

    // Show AliExpress results
    if (aliExpressResults.length > 0) {
      console.log('\n🛍️ ALIEXPRESS RESULTS:');
      console.log('-'.repeat(50));

      aliExpressResults.slice(0, 5).forEach((item, index) => {
        console.log(`${(index + 1).toString().padStart(2)}. ${item.name}`);
        console.log(`    💰 Price: ${item.price}`);
        console.log(`    🔗 Link: ${item.link}`);
        console.log('');
      });

      if (aliExpressResults.length > 5) {
        console.log(`... and ${aliExpressResults.length - 5} more AliExpress items`);
      }
    } else {
      console.log('\n🛍️ No AliExpress results found');
    }

    // Price comparison analysis
    if (allResults.length > 0) {
      console.log('\n📈 PRICE ANALYSIS:');
      console.log('-'.repeat(40));

      // Extract numeric prices
      const ebayPrices = ebayResults
        .map(item => {
          const match = item.price.match(/\$?(\d+(?:\.\d+)?)/);
          return match ? parseFloat(match[1]) : null;
        })
        .filter(price => price !== null);

      const amazonPrices = amazonResults
        .map(item => {
          const match = item.price.match(/\$?(\d+(?:\.\d+)?)/);
          return match ? parseFloat(match[1]) : null;
        })
        .filter(price => price !== null);

      const dhgatePrices = dhgateResults
        .map(item => {
          const match = item.price.match(/\$?(\d+(?:\.\d+)?)/);
          return match ? parseFloat(match[1]) : null;
        })
        .filter(price => price !== null);

      const aliExpressPrices = aliExpressResults
        .map(item => {
          const match = item.price.match(/\$?(\d+(?:\.\d+)?)/);
          return match ? parseFloat(match[1]) : null;
        })
        .filter(price => price !== null);

      if (ebayPrices.length > 0) {
        const avgEbay = ebayPrices.reduce((a, b) => a + b, 0) / ebayPrices.length;
        console.log(`🛒 Average eBay price: $${avgEbay.toFixed(2)} (${ebayPrices.length} items)`);
      }

      if (amazonPrices.length > 0) {
        const avgAmazon = amazonPrices.reduce((a, b) => a + b, 0) / amazonPrices.length;
        console.log(`📦 Average Amazon price: $${avgAmazon.toFixed(2)} (${amazonPrices.length} items)`);
      }

      if (dhgatePrices.length > 0) {
        const avgDhgate = dhgatePrices.reduce((a, b) => a + b, 0) / dhgatePrices.length;
        console.log(`📦 Average DHgate price: $${avgDhgate.toFixed(2)} (${dhgatePrices.length} items)`);
      }

      if (aliExpressPrices.length > 0) {
        const avgAliExpress = aliExpressPrices.reduce((a, b) => a + b, 0) / aliExpressPrices.length;
        console.log(`🛍️ Average AliExpress price: $${avgAliExpress.toFixed(2)} (${aliExpressPrices.length} items)`);
      }

      // Currency comparison: all USD
      if (ebayPrices.length > 0 && amazonPrices.length > 0) {
        const avgEbay = ebayPrices.reduce((a, b) => a + b, 0) / ebayPrices.length;
        const avgAmazon = amazonPrices.reduce((a, b) => a + b, 0) / amazonPrices.length;

        console.log(`\n💱 eBay vs Amazon:`);
        console.log(`   eBay average: $${avgEbay.toFixed(2)}`);
        console.log(`   Amazon average: $${avgAmazon.toFixed(2)}`);

        if (avgEbay < avgAmazon) {
          console.log(`   💡 eBay appears cheaper by $${(avgAmazon - avgEbay).toFixed(2)} on average`);
        } else {
          console.log(`   💡 Amazon appears cheaper by $${(avgEbay - avgAmazon).toFixed(2)} on average`);
        }
      }

      if (dhgatePrices.length > 0 && aliExpressPrices.length > 0) {
        const avgDhgate = dhgatePrices.reduce((a, b) => a + b, 0) / dhgatePrices.length;
        const avgAliExpress = aliExpressPrices.reduce((a, b) => a + b, 0) / aliExpressPrices.length;

        console.log(`\n💱 DHgate vs AliExpress:`);
        console.log(`   DHgate average: $${avgDhgate.toFixed(2)}`);
        console.log(`   AliExpress average: $${avgAliExpress.toFixed(2)}`);

        if (avgDhgate < avgAliExpress) {
          console.log(`   💡 DHgate appears cheaper by $${(avgAliExpress - avgDhgate).toFixed(2)} on average`);
        } else {
          console.log(`   💡 AliExpress appears cheaper by $${(avgDhgate - avgAliExpress).toFixed(2)} on average`);
        }
      }

      // Comprehensive cross-site price comparison
      const siteAverages = [];
      if (ebayPrices.length > 0) {
        const avg = ebayPrices.reduce((a, b) => a + b, 0) / ebayPrices.length;
        siteAverages.push({ site: 'eBay', average: avg, count: ebayPrices.length });
      }
      if (amazonPrices.length > 0) {
        const avg = amazonPrices.reduce((a, b) => a + b, 0) / amazonPrices.length;
        siteAverages.push({ site: 'Amazon', average: avg, count: amazonPrices.length });
      }
      if (dhgatePrices.length > 0) {
        const avg = dhgatePrices.reduce((a, b) => a + b, 0) / dhgatePrices.length;
        siteAverages.push({ site: 'DHgate', average: avg, count: dhgatePrices.length });
      }
      if (aliExpressPrices.length > 0) {
        const avg = aliExpressPrices.reduce((a, b) => a + b, 0) / aliExpressPrices.length;
        siteAverages.push({ site: 'AliExpress', average: avg, count: aliExpressPrices.length });
      }

      if (siteAverages.length >= 2) {
        console.log(`\n🏆 CROSS-SITE PRICE COMPARISON:`);
        console.log('-'.repeat(50));

        // Sort by average price (lowest to highest)
        siteAverages.sort((a, b) => a.average - b.average);

        console.log('📊 Sites ranked by average price (lowest to highest):');
        siteAverages.forEach((site, index) => {
          const rank = ['🥇', '🥈', '🥉', '4️⃣'][index] || `${index + 1}.`;
          console.log(`   ${rank} ${site.site}: $${site.average.toFixed(2)} (${site.count} items)`);
        });

        // Show price range across all sites
        const lowestPrice = siteAverages[0].average;
        const highestPrice = siteAverages[siteAverages.length - 1].average;
        const priceDifference = highestPrice - lowestPrice;

        console.log(`\n💰 Price Range Analysis:`);
        console.log(`   Lowest average: ${siteAverages[0].site} - $${lowestPrice.toFixed(2)}`);
        console.log(`   Highest average: ${siteAverages[siteAverages.length - 1].site} - $${highestPrice.toFixed(2)}`);
        console.log(`   Total price difference: $${priceDifference.toFixed(2)}`);

        if (priceDifference > 50) {
          console.log(`   ⚠️  Large price variation detected! Consider all options carefully.`);
        } else if (priceDifference > 20) {
          console.log(`   💡 Moderate price differences - shop around for best deals.`);
        } else {
          console.log(`   ✅ Prices are relatively consistent across sites.`);
        }

        // Show potential savings
        if (siteAverages.length >= 2) {
          const bestDeal = siteAverages[0];
          const worstDeal = siteAverages[siteAverages.length - 1];
          const savings = worstDeal.average - bestDeal.average;

          console.log(`\n💸 Potential Savings:`);
          console.log(`   Best deal: ${bestDeal.site} ($${bestDeal.average.toFixed(2)} average)`);
          console.log(`   Could save up to $${savings.toFixed(2)} by choosing ${bestDeal.site} over ${worstDeal.site}`);
        }
      }
    }

    console.log('\n✅ Price comparison complete!');
    console.log('💡 Tip: Prices may vary due to shipping costs, item condition, and currency exchange rates.');

  } catch (error) {
    console.error('❌ Main function failed:', error);
  }
}

// Wrap main execution in async function
(async () => {
  await main();
})().catch(console.error);

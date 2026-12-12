if (window.location.href.match(/\/book\/show\//)) {
    main();
}

function sanitizeText(text) {

    return text.replace(/[\u{0080}-\u{FFFF}]/gu, ''); // Remove non-ASCII characters
}


async function main(){
    const summaryDiv = document.createElement('div');
    summaryDiv.id = 'review-consensus';
    summaryDiv.style.lineHeight = '1.37';

    const contentContainerDiv = document.createElement('div');
    contentContainerDiv.className = 'TruncatedContent__text TruncatedContent__text--large';
    contentContainerDiv.setAttribute('data-testid', 'contentContainer');

    const detailsLayoutRightParagraph = document.createElement('div');
    detailsLayoutRightParagraph.className = 'DetailsLayoutRightParagraph';

    const widthConstrainedDiv = document.createElement('div');
    widthConstrainedDiv.className = 'DetailsLayoutRightParagraph__widthConstrained';

    

    // Create the bold text
    const boldText = document.createElement('strong');
    boldText.className = 'Formatted';
    boldText.innerText = 'Review Consensus';

    // Create the normal text
    const normalText = document.createElement('p');
    normalText.className = 'Formatted';
    normalText.id = 'review-consensus-text'; // For dynamically updating the text
    normalText.innerText = 'Generating...';

    // Assemble the structure
    widthConstrainedDiv.appendChild(boldText);
    widthConstrainedDiv.appendChild(normalText);
    detailsLayoutRightParagraph.appendChild(widthConstrainedDiv);
    contentContainerDiv.appendChild(detailsLayoutRightParagraph);
    summaryDiv.appendChild(contentContainerDiv);

    // Append the div to the page
    const bookSummaryElement = document.querySelector('.BookPageMetadataSection__description');

    // Insert the div right after the book summary
    if (bookSummaryElement) {
        bookSummaryElement.parentNode.insertBefore(summaryDiv, bookSummaryElement.nextSibling);
    }


    const reviews = await getReviews();
    if (reviews.length === 0) {
        normalText.innerText = 'No community reviews available to summarize.';
        return;
    }

    chrome.runtime.sendMessage({ reviews }, function(response) {
        if (chrome.runtime.lastError || typeof response?.consensus !== 'string' ||
            !response.consensus.trim()) {
            normalText.innerText = 'Review consensus unavailable.';
            return;
        }
        normalText.innerText = response.consensus;
    });
}

async function getReviews() {
    const maxAttempts = 5;
    const englishRegex = /^[A-Za-z0-9.,!?;:'"(){}\[\]\s-]*$/;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        await sleep(1000);
        const start = document.querySelector('#CommunityReviews');
        const reviews = [];
        for (let element = start?.nextElementSibling; element; element = element.nextElementSibling) {
            for (const review of element.querySelectorAll('.ReviewText__content .TruncatedContent__text .Formatted')) {
                const text = sanitizeText(review.innerText).trim();
                if (text && englishRegex.test(text)) reviews.push(text);
            }
        }
        if (reviews.length) return reviews;
    }
    return [];
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/*
 * The claim view: the React application baked into every exported HTML file.
 *
 * It is a real JS file (not a string inside a .ts module) so an editor can
 * read, format and lint it. buildHtml() inlines the React UMD bundles, then
 * `window.__CLAIM__`, then this file. `D` is that payload.
 */
(function () {
  'use strict';

  var h = React.createElement;
  var D = window.__CLAIM__;

  function App() {
    var hoverState = React.useState(null);
    var hoveredKey = hoverState[0];
    var setHoveredKey = hoverState[1];

    function handleHover(key) {
      if (key === null) {
        setHoveredKey(null);
        return;
      }
      setHoveredKey(key);
      window.requestAnimationFrame(function () {
        var el = document.querySelector('.el[data-key="' + key + '"]');
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
      });
    }

    // ----- Section 1: the electronic claim (raw EDI, element-highlightable) -----
    var claimLines = D.segments.map(function (seg, si) {
      var parts = [];
      seg.elements.forEach(function (el, ei) {
        var title = el.name ? el.name + (el.description ? ' \u2014 ' + el.description : '') : seg.id + (ei + 1);
        parts.push(h('span', {
          key: el.key,
          'data-key': el.key,
          className: 'el' + (hoveredKey === el.key ? ' el-hl' : ''),
          onMouseEnter: function () { handleHover(el.key); },
          onMouseLeave: function () { handleHover(null); },
          title: title
        }, el.value));
        if (ei < seg.elements.length - 1) {
          parts.push(h('span', { key: el.key + '|', className: 'sep' }, '*'));
        }
      });
      return h('div', { key: 'seg-' + si, className: 'claim-line' },
        h('span', { className: 'claim-gutter' }, String(si + 1) + '. ' + seg.id),
        h('span', { className: 'claim-raw' }, parts)
      );
    });

    // ----- Section 2: parsed fields as form fields (label = data type, input = data) -----
    var fieldGroups = [];
    D.segments.forEach(function (seg, si) {
      var rows = [];
      seg.elements.forEach(function (el) {
        if (el.display === '') return;
        rows.push(h('div', {
          key: el.key,
          className: 'field-row' + (hoveredKey === el.key ? ' row-hl' : ''),
          onMouseEnter: function () { handleHover(el.key); },
          onMouseLeave: function () { handleHover(null); }
        },
          h('label', { className: 'field-label', title: el.name }, el.name),
          h('input', {
            className: 'field-value',
            readOnly: true,
            value: el.display,
            'aria-label': el.name
          })
        ));
      });
      if (rows.length === 0) return;
      fieldGroups.push(h('div', { key: 'group-' + si, className: 'field-group' },
        h('div', { className: 'field-group-head' }, seg.id + (seg.name ? ' \u2014 ' + seg.name : '')),
        rows
      ));
    });

    return h('div', { className: 'page' },
      h('header', { className: 'page-header' },
        h('h1', null, 'EDI 837 Claim'),
        h('div', { className: 'page-meta' },
          'Claim ID: ' + D.claimId + '  \u00b7  ' + D.segmentCount + ' segments  \u00b7  ' +
          D.elementCount + ' fields  \u00b7  generated ' + D.generatedAt
        )
      ),
      h('div', { className: 'columns' },
        h('section', { className: 'card' },
          h('h2', { className: 'card-title' }, 'Electronic Claim'),
          h('div', { className: 'card-body claim-scroll' }, claimLines)
        ),
        h('section', { className: 'card' },
          h('h2', { className: 'card-title' }, 'Parsed Fields'),
          h('div', { className: 'card-body fields-scroll' }, fieldGroups)
        )
      ),
      h('footer', { className: 'page-footer' },
        'Hover a field name or value to highlight where it appears in the electronic claim (and vice versa). ' +
        'Field labels were retrieved from the local vector database (837 X222 knowledge base).'
      )
    );
  }

  var root = ReactDOM.createRoot(document.getElementById('root'));
  root.render(h(App));
})();
